"""Build an UNEXECUTED standard notebook; native execution is a separate validation step."""

import argparse
import json
from pathlib import Path


def make_notebook(observed: dict | None = None) -> dict:
    notebook = {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python"},
            "research_agent": {
                "scope": "engineering_fixture",
                "paper_reproduction": False,
                "browser_verified": False,
                "execution_backend": "unexecuted_template",
            },
        },
        "cells": [
            {
                "id": "scope",
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "# Generic comparison core: two engineering profiles\n",
                    "This is not a paper reproduction or a sandbox validation.\n",
                    "The same trusted runner compares numeric sorting and text tokenization.\n",
                    "Open this notebook with the project root on the Python module path.\n",
                ],
            },
            {
                "id": "comparison",
                "cell_type": "code",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": [
                    "import json\n",
                    "from bigdata_project.core.comparison import run_comparison\n",
                    "result = run_comparison()\n",
                    "print(json.dumps(result, indent=2))\n",
                ],
            },
            {
                "id": "checks",
                "cell_type": "code",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": [
                    "runs = result['runs']\n",
                    "assert runs[0]['outputs'] == runs[1]['outputs']\n",
                    "assert list(runs[2]['metrics'].values())[0] < list(runs[3]['metrics'].values())[0]\n",
                    "print('Contract and observed-output checks passed for trusted fixtures only.')\n",
                ],
            },
            {
                "id": "limits",
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "## Interpretation and limits\n",
                    "Both sorting implementations return the correct outputs on the same three cases.\n",
                    "The tokenization difference reflects the declared fixture contract, not a general superiority claim.\n",
                    "Tiny native timings are recorded for transparency, not publication-grade performance rankings.\n",
                    "Live model integration, generated-code isolation and real-study validation remain separate acceptance gates.\n",
                ],
            },
        ],
    }

    if observed is not None:
        if observed.get("scope") != "engineering_fixture":
            raise ValueError("This notebook template only records bundled engineering fixtures")
        notebook["cells"][0]["source"] = [
            "# Recorded engineering comparison\n",
            "This is not a paper reproduction or a sandbox validation.\n",
            "Saved observations and exploratory reruns are separate records.\n",
            "Use the recorded project runtime to rerun these trusted fixtures.\n",
        ]
        notebook["cells"][3]["source"] = [
            "## Interpretation and limits\n",
            "Results describe only these bundled cases and their declared contracts.\n",
            "Tiny native timings are not publication-grade performance rankings.\n",
            "Reruns do not change the saved observation snapshot.\n",
        ]
        profile_ids = {run["profile_id"] for run in observed["runs"]}
        if len(profile_ids) == 1:
            profile_id = next(iter(profile_ids))
            notebook["cells"][1]["source"][2] = f"result = run_comparison({profile_id!r})\n"
        notebook["cells"][2]["source"] = [
            "runs = result['runs']\n",
            "assert all(run['status'] == 'succeeded' for run in runs)\n",
            "assert all(run['case_count'] == len(run['outputs']) for run in runs)\n",
            "assert all(0 <= run['metrics']['exact_case_fraction/v1'] <= 1 for run in runs)\n",
            "print('Contract checks passed for these trusted fixtures only.')\n",
        ]
        notebook["metadata"]["research_agent"]["snapshot_backend"] = observed["runtime"]["backend"]
        notebook["cells"].insert(1, {
            "id": "observed-snapshot",
            "cell_type": "markdown",
            "metadata": {},
            "source": [
                "## Observed fixture snapshot\n",
                "Captured from the trusted native comparison, not from executing this Notebook.\n",
                "The code cells below are unexecuted rerun instructions.\n\n",
                "```json\n",
                json.dumps(observed, ensure_ascii=False, allow_nan=False, indent=2),
                "\n```\n",
            ],
        })

    return notebook


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(make_notebook(), ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote unexecuted notebook: {args.output}")


if __name__ == "__main__":
    main()
