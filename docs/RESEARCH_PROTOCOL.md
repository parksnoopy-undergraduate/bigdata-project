# Minimal Research Protocol — P09-A

## Status and scope of approval

This draft is under review and covers both a no-cost adaptation experiment and a retest of the methods in the original papers.
The user approved the sequence P09-A → P06 verification → minimal pilot.
When asked to confirm the pilot scope, the user requested both the no-cost adaptation and the retest of the original methods.
Keep separate records for the two tracks. The approved models and overall spending limit are specified below.
The ground truth review process and final evaluation criteria are not yet settled.
Approval for paid inference covers only research requests that use the two specified models and stay within the total budget. It does not authorize deployment, execution of arbitrary generated code, or substitution of other models.
Until the protocol is final, do not create the final evaluation material or adjust the criteria in light of observed results.
Follow the existing [research validity plan](./PLAN.md#research-validity-plan) and [verification contract](./RELEASE_GATE.md).

## Preflight evidence review

Do not assume that a quotation from the source supports the values or conditions attributed to a method. Check the numbers, units, and method names against the context in the same source block. Flag missing reported values and differences in run settings. Automated checks identify items for review; they do not establish what the text means.

The review screen uses a dedicated A2UI v0.9 catalog to group related items and quotations and asks for one decision at a time. If the decision is deferred, do not run the experiment. Accepting a group for exploratory use excludes its uncertain claims from the evidence without altering the source. Clear contradictions must be corrected in a new plan. Obtain separate approval to run the experiment. Do not reuse prior approval if the source blocks, plan, implementation, evaluator, budget, or review history change.

Assess separately whether the values reported in the papers are directly comparable and whether the methods can be retested under common conditions. If the difference from the baseline changes sign after tightening controls with the same seed, record a direction reversal. Do not use it as evidence of statistical significance or of either method's superiority.

## Research questions

1. Can we extract experimental values from academic papers, correctly link them to their conditions, and provide evidence to allow, reject, or defer direct comparison?
2. In a controlled experiment with a reviewed, frozen implementation, can we independently recompute the evaluation scores and regenerate the notebook from the raw results?

Success on question 2 does not establish extraction accuracy for question 1 or demonstrate successful reproduction of the original papers.

## Candidate papers reviewed

We propose the following two papers as initial candidates. Both are publicly available in full.
At the time of review, the project contained neither paper PDFs for analysis nor ground truth data for the study.

- Word2Passage: Word-level Importance Re-weighting for Query Expansion, ACL 2025 Findings.[1][2]
- Exp4Fuse: A Rank Fusion Framework for Enhanced Sparse Retrieval using Large Language Model-based Query Expansion, ACL 2025 Findings.[3][4]

Word2Passage uses an LLM to generate references at multiple levels, adjusts word importance, and reweights terms.[2]
Exp4Fuse uses two retrieval paths, one for the original query and one for the LLM-expanded query, along with a modified rank fusion procedure.[4]
Therefore, do not label a run of BM25 or standard RRF alone that omits LLM generation as a reproduction of either paper's method.
Label values from the original papers' tables as `reported_only` and keep them separate from actual run results.

## Feasibility review and immediate decisions

The authors' repositories describe the use of a GPU or a separate retrieval toolkit and the LLM generation procedures.[7][8]
The Exp4Fuse repository points to examples of generated documents for TREC DL19, but we could not confirm that it provides generated material for SciFact.[7]
We did not run any unreviewed author code or notebooks or download any models, indexes, or retrieval corpora.

Keep the pilot tracks separate as follows:

- No-cost controlled adaptation experiment: Compare BM25 against a prespecified approach using PRF query expansion and rank fusion on the same SciFact corpus, queries, and qrels.
  This is a separate `adapted_retest` without an LLM, not a faithful implementation of the original methods. Freeze the PRF definition and all settings before observing results.
  Use the two papers to validate extraction and comparison. Use this pilot run to validate run logging, evaluation, and recomputation.
- Retest of the original methods: Obtain the verified generated material or approved LLM execution and retrieval environment that the original methods require. Then review fidelity to those methods before running the experiment.
  Keep feasibility at `unknown` until the necessary materials, costs, and resources are confirmed.

The BEIR dataset card for the proposed SciFact dataset provides information about the corpus, queries, and benchmark.[6]
The original SciFact repository specifies different terms of use for claims and annotations than for abstracts. Before downloading, verify the source, version, and usage rights of the exact artifact.[5]
Dataset size here means the number of documents in the retrieval corpus. It is not the number of academic papers analyzed and does not establish that the course's scale requirement is met.

Run the no-cost adaptation first, then retest the original methods. Before each track, verify the actual materials, execution environment, models, and spending limit.
Do not mark the original-method track as feasible until the required materials and environment are actually available.
Do not silently substitute FiQA or another dataset, or generate missing material and attribute it to the original authors.

## Approved models and spending limits

The user specified `deepseek-4.1-flash-1017` and `jev-1.14`, then explicitly confirmed the mapping of API identifiers to roles below.
Do not silently correct typos in the supplied names or substitute a latest alias.

| Role | Approved API identifier | Usage rule |
| --- | --- | --- |
| Extract information from papers and generate query expansions | `deepseek/deepseek-v4.1-flash-1017` | Use the published identifier for this specific snapshot.[10] |
| Assist with evidence checks and classification | `typesafe/jev-1.14` | Use as a decision model, not a text generation model.[11][12] |

Send Jev requests as Choice questions through the Decisions API, not as chat completions.[13]
Treat response probabilities and confidence scores as material for review, never as ground truth, human approval, or authorization to run an experiment.
Preserve the original requested model ID separately from the canonical response model ID confirmed by metadata. Reject unauthorized model changes.
Check metadata through the individual model's lookup endpoint. Omission from the default text model list does not establish that a model is unavailable.[14]
At the time of the check, the specified Jev decision model was absent from the default text model list but appeared in the individual lookup.[9][16]

The total budget is USD 1 across both models, all papers, and all experiment tracks combined.
Do not renew the budget for each model or stage, or reset the journal to hide spending.
Set a ceiling of 100 requests when preparing for execution. This does not guarantee that 100 requests will be available or affordable.
Before each request, add actual spending to date, reservations for requests whose costs remain unconfirmed, and the reservation for the new request. Check the sum against the overall limit.
For conditional pricing, reserve funds conservatively using the highest confirmed rate for each charge.
Do not assume an undisclosed fixed per-request fee is free or replace an unknown cost with 0.
This policy governs local request approval. It does not guarantee a hard billing cap on the provider account.

### Current API preflight findings

The individual metadata responses for both models included input and output rates but omitted `pricing.request`.[15][16]
The live browser preflight also ended with `blocked_missing_request_price` for both models.
We observed only two metadata GET requests during the check. No inference POST request was sent.
The key was read from the file into memory only. Its value was not recorded in responses, artifacts, or logs.
This check confirmed the presence of the key and the metadata request path. It did not verify account authentication, actual inference, or billing.
Keep paid research requests on hold until there is evidence of the exact fixed per-request fee or a separate cost approval policy has been reviewed.
Do not report this block as a failure of the research hypothesis or as an extraction performance result.

## Extraction material and unit of review

The initial scope covers experimental observations supported by the main text, tables, captions, and footnotes of the candidate papers.
Each record links a source, method, dataset, evaluation conditions, metric, and value.
Score the match of an individual number separately from the correctness of the conditions linked to it.
DSH interprets paper-specific terminology, scope, negation, comparisons, units and measurement assignments. Each new claim and reported result must include an exact citation and an assessment (`supported`, `uncertain` or `conflicting`) with a nonempty reason. When the link cannot be established, report uncertainty rather than inferring support from matching numbers.

The host checks source membership, numerical consistency, declared method and metric bindings, configuration and approval independently. DSH cannot override these checks. Uncertain or conflicting interpretations and missing assessments in legacy plans require review. A supported assessment is neither scientific validation nor authorization to execute.

The initial 30–50 records are a proposed workload to confirm after reviewing the material, not a guarantee of an adequate sample.
After obtaining the full texts and securing protocol approval, record the final count, breakdown by paper, and reasons for inclusion and exclusion in the manifest.

Do not label AI-generated draft annotations as human-reviewed ground truth.
If no independent reviewer is available, disclose that fact and defer the final judgment on scholarly accuracy.
Keep public regression counterexamples separate from the final evaluation material. Do not supply the final ground truth as input to model development or revision, or make it available to the public runner.
Use fixture responses only to verify integration. Do not report them as actual LLM extraction performance.

## Rules for comparison decisions

Assess the comparability of reported results independently of the feasibility of a controlled retest.
Link each decision to the protocol and ruleset versions, observation identifiers, and the reasons and evidence references for each condition.
Classify each condition by role: controlled condition, treatment variable, or observed variable. Record statuses such as unverified, unreported, not applicable, and conflicting separately from the role.
Do not approve direct comparison unless the corpus, evaluation queries, qrels, metric definition, cutoff, and aggregation are confirmed to match or to be equivalent in all relevant respects.
Identical dataset names or matching null values do not establish equivalence.
If any condition is confirmed to be incompatible, retain the rejection of direct comparison and its reasons even if other conditions remain unverified.
If the text and a table conflict, require human review rather than choosing one arbitrarily.
Allow differences in treatment variables within the approved scope. Do not bypass controls by reclassifying other controlled conditions as treatment variables.
Neither a retest proposal nor a feasibility decision authorizes execution.

## Evaluation contract to freeze when finalizing the protocol

- Extraction: Record matching, ground truth for each field, handling of missing, duplicate, and extra records, verification of condition links and the location and meaning of evidence, and tolerances for numbers and units.
- Comparison: Class definitions for each axis, reasons for definitive rejection or unverified status, incorrect comparison approvals, performance by class, deferral rate, and coverage.
- Execution: Exact definitions of the selected methods, controlled conditions and treatment variables, evaluation queries and qrels, metric definitions, tie handling, and execution budget.
- Recomputation: For each case, identify the raw output, reference ground truth, evaluator, code, settings, and runtime, and specify the criteria for numerical agreement.
- Integrity: Detect unauthorized changes even when aggregate values remain identical. Preserve separate records of approved changes.
- Acceptance criteria: Public counterexamples and evaluator checks with reference ground truth must yield the expected results.
  Approve the final quantitative thresholds for extraction quality and comparison usefulness after finalizing the material and review scope but before the final evaluation.
  If thresholds lack approval, human review of the ground truth is incomplete, or extraction has not run on a real model, leave the affected research claim marked `INSUFFICIENT EVIDENCE`.

## Work completed and work outstanding

In this phase, we examined the implementation in the repository, publicly available papers, the authors' repositories, and dataset terms of use.
We have not yet compiled ground truth data, run extraction with a real model, conducted retrieval experiments, implemented new comparison decisions, or recomputed the research results.
Include progress records and results in the [verification contract](./RELEASE_GATE.md) only when supported by evidence from actual runs.

## Sources

[1] https://aclanthology.org/2025.findings-acl.434
[2] https://aclanthology.org/2025.findings-acl.434.pdf
[3] https://aclanthology.org/2025.findings-acl.9
[4] https://aclanthology.org/2025.findings-acl.9.pdf
[5] https://github.com/allenai/scifact/blob/master/LICENSE.md
[6] https://huggingface.co/datasets/BeIR/scifact
[7] https://github.com/liuliuyuan6/Exp4Fuse
[8] https://github.com/DISL-Lab/Word2Passage
[9] https://openrouter.ai/api/v1/models
[10] https://openrouter.ai/deepseek/deepseek-v4.1-flash-1017
[11] https://openrouter.ai/typesafe/jev-1.14
[12] https://openrouter.ai/docs/guides/community/jev
[13] https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-request
[14] https://openrouter.ai/docs/guides/overview/models
[15] https://openrouter.ai/api/v1/model/deepseek/deepseek-v4.1-flash-1017
[16] https://openrouter.ai/api/v1/model/typesafe/jev-1.14
