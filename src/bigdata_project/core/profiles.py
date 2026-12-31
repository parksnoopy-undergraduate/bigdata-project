"""Two deliberately unrelated engineering fixtures. These are not paper reproductions."""

from __future__ import annotations

import re
import math
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

from .contracts import (
    ComparisonModule,
    OutputRecord,
    TaskProfile,
)


def exact_fraction(
    outputs: Sequence[OutputRecord], references: Mapping[str, Any]
) -> float:
    if not outputs or set(references) != {item.case_id for item in outputs}:
        raise ValueError("References must cover the exact evaluation population")
    return sum(item.value == references[item.case_id] for item in outputs) / len(
        outputs
    )


class SortProfile(TaskProfile):
    profile_id = "numeric.sort/v1"
    metric_id = "exact_case_fraction/v1"

    def validate_input(self, payload: Any) -> None:
        if not isinstance(payload, list) or any(type(x) is not int for x in payload):
            raise ValueError("Sort profile requires a list of integers (not booleans)")

    def validate_output(self, value: Any) -> None:
        self.validate_input(value)

    def evaluate(self, outputs, references):
        return {self.metric_id: exact_fraction(outputs, references)}


class TokenProfile(TaskProfile):
    profile_id = "text.unique_tokens/v1"
    metric_id = "exact_case_fraction/v1"

    def validate_input(self, payload: Any) -> None:
        if type(payload) is not str:
            raise ValueError("Token profile requires text")

    def validate_output(self, value: Any) -> None:
        if not isinstance(value, list) or any(type(x) is not str for x in value):
            raise ValueError("Token profile requires a list of strings")

    def evaluate(self, outputs, references):
        return {self.metric_id: exact_fraction(outputs, references)}


class BuiltinSort(ComparisonModule):
    method_id = "builtin_sort"
    profile_id = SortProfile.profile_id

    def run(self, inputs, parameters, context):
        return [OutputRecord(x.case_id, sorted(x.payload)) for x in inputs]


class InsertionSort(ComparisonModule):
    method_id = "insertion_sort"
    profile_id = SortProfile.profile_id

    def run(self, inputs, parameters, context):
        result = []
        for item in inputs:
            values = list(item.payload)
            for i in range(1, len(values)):
                value, j = values[i], i - 1
                while j >= 0 and values[j] > value:
                    values[j + 1] = values[j]
                    j -= 1
                values[j + 1] = value
            result.append(OutputRecord(item.case_id, values))
        return result


class WhitespaceTokens(ComparisonModule):
    method_id = "whitespace_tokens"
    profile_id = TokenProfile.profile_id

    def run(self, inputs, parameters, context):
        return [
            OutputRecord(x.case_id, sorted(set(x.payload.lower().split())))
            for x in inputs
        ]


class WordTokens(ComparisonModule):
    method_id = "word_tokens"
    profile_id = TokenProfile.profile_id

    def run(self, inputs, parameters, context):
        return [
            OutputRecord(x.case_id, sorted(set(re.findall(r"\w+", x.payload.lower()))))
            for x in inputs
        ]


class RetrievalProfile(TaskProfile):
    profile_id = "retrieval.rank/v1"
    metric_id = "ndcg_at_10/v1"

    def validate_input(self, payload):
        if type(payload) is not dict or set(payload) != {"query", "corpus"}:
            raise ValueError("Retrieval input requires query and corpus")
        if type(payload["query"]) is not str or len(payload["query"]) > 4096:
            raise ValueError("Invalid query")
        corpus = payload["corpus"]
        if type(corpus) is not list or not 1 <= len(corpus) <= 10000:
            raise ValueError("Invalid corpus size")
        ids = set()
        for doc in corpus:
            if (type(doc) is not dict or set(doc) != {"id", "text"}
                or type(doc["id"]) is not str or not doc["id"] or len(doc["id"]) > 256
                or type(doc["text"]) is not str or len(doc["text"]) > 100000
                or doc["id"] in ids):
                raise ValueError("Invalid or duplicate corpus document")
            ids.add(doc["id"])

    def validate_output(self, value):
        if (type(value) is not list or len(value) > 10000
            or any(type(x) is not str or not x for x in value)
            or len(value) != len(set(value))):
            raise ValueError("Ranking must contain unique document IDs")

    def validate_result(self, payload, value):
        if not set(value) <= {doc["id"] for doc in payload["corpus"]}:
            raise ValueError("Ranking contains unknown document IDs")

    def validate_reference(self, payload, reference):
        if type(reference) is not dict or not set(reference) <= {d["id"] for d in payload["corpus"]}:
            raise ValueError("Invalid qrels document IDs")
        if any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 100 for v in reference.values()):
            raise ValueError("Invalid relevance grade")

    def evaluate(self, outputs, references):
        def dcg(grades):
            return sum((2 ** grade - 1) / math.log2(i + 2) for i, grade in enumerate(grades[:10]))
        values = []
        for output in outputs:
            qrels = references[output.case_id]
            ideal = dcg(sorted(qrels.values(), reverse=True))
            values.append(dcg([qrels.get(doc_id, 0) for doc_id in output.value]) / ideal if ideal else 0.0)
        return {self.metric_id: sum(values) / len(values)}


def _tokens(text):
    return re.findall(r"\w+", text.lower())


def _rank(query, corpus):
    # BM25 Okapi: k1=1.2, b=0.75; positive Robertson IDF; ID tie-break.
    docs = [(doc["id"], Counter(_tokens(doc["text"]))) for doc in corpus]
    lengths = [sum(counts.values()) for _, counts in docs]
    avg = sum(lengths) / len(docs) or 1
    terms = sorted(set(query))
    df = {term: sum(term in counts for _, counts in docs) for term in terms}
    scores = []
    for (doc_id, counts), length in zip(docs, lengths):
        score = 0.0
        for term in terms:
            freq = counts[term]
            idf = math.log(1 + (len(docs) - df[term] + 0.5) / (df[term] + 0.5))
            score += idf * freq * 2.2 / (freq + 1.2 * (0.25 + 0.75 * length / avg))
        scores.append((doc_id, score))
    return [doc_id for doc_id, _ in sorted(scores, key=lambda x: (-x[1], x[0]))]


class BM25(ComparisonModule):
    method_id = "bm25/v1"
    profile_id = RetrievalProfile.profile_id

    def run(self, inputs, parameters, context):
        if parameters:
            raise ValueError("BM25 parameters are fixed")
        return [OutputRecord(item.case_id, _rank(_tokens(item.payload["query"]), item.payload["corpus"])) for item in inputs]


class BM25PRFRRF(ComparisonModule):
    """Adapted non-LLM expansion: top 3 documents, 5 terms, RRF k=60."""
    method_id = "bm25_prf_rrf/v1"
    profile_id = RetrievalProfile.profile_id

    def run(self, inputs, parameters, context):
        if parameters:
            raise ValueError("Feedback parameters are fixed")
        outputs = []
        for item in inputs:
            payload = item.payload
            query = _tokens(payload["query"])
            initial = _rank(query, payload["corpus"])
            by_id = {doc["id"]: doc for doc in payload["corpus"]}
            counts = Counter(token for doc_id in initial[:3] for token in _tokens(by_id[doc_id]["text"]) if token not in query)
            terms = [term for term, _ in sorted(counts.items(), key=lambda x: (-x[1], x[0]))[:5]]
            expanded = _rank(query + terms, payload["corpus"])
            scores: dict[str, float] = {}
            for ranking in (initial, expanded):
                for rank, doc_id in enumerate(ranking, 1):
                    scores[doc_id] = scores.get(doc_id, 0.0) + 1 / (60 + rank)
            outputs.append(OutputRecord(item.case_id, sorted(scores, key=lambda doc_id: (-scores[doc_id], doc_id))))
        return outputs


def get_builtin(implementation_id: str, profile_id: str) -> ComparisonModule:
    implementations = {cls.method_id: cls for cls in (BuiltinSort, InsertionSort, WhitespaceTokens, WordTokens, BM25, BM25PRFRRF)}
    cls = implementations.get(implementation_id)
    if cls is None or cls.profile_id != profile_id:
        raise ValueError("unsupported_builtin: " + implementation_id)
    return cls()


def get_profile(profile_id: str) -> TaskProfile:
    profiles = {
        SortProfile.profile_id: SortProfile,
        TokenProfile.profile_id: TokenProfile,
        RetrievalProfile.profile_id: RetrievalProfile,
    }
    if profile_id not in profiles:
        raise ValueError("unsupported_profile: " + profile_id)
    return profiles[profile_id]()
