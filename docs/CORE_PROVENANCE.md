# Core adoption record

## Source and scope

The maintained Python core adapts the user-supplied local reference at repository revision `bca4fbd6ce204cf620fc7abf33eb0c17369b5716`.
The reviewed source directories were `generic_research_agent_handoff/research_core/` and `generic_research_agent_handoff/tests/`.
The local reference may be removed; it is not a build or runtime dependency.

The supplied checksum manifest does not match those source bytes.
This record identifies the bytes actually reviewed, not the original archive's identity.
The formatting revision was inspected separately from the reference's historical validation claims.

## Adopted source identities

Hashes use SHA-256 over the source files before adaptation.

| Source relative to the local reference | SHA-256 |
| --- | --- |
| `research_core/__init__.py` | `69baaebe34d01451533655321eb9c55f46bd43b8303f71d6d74c3b219ed43041` |
| `research_core/assembly.py` | `831310b10d9dc9e1e75050560134fc8443fa859020169942e37e759ab9962b9c` |
| `research_core/comparability.py` | `92d91b479243705980fd8d0fed8200d68dfd9f2976f13b94dea5c2e4732e7890` |
| `research_core/contracts.py` | `90a08bcbddd263592d8f132a32e0871f4735e0bbf03d7d44a1791cb2e03d7355` |
| `research_core/demo.py` | `911628a4cf071ec0e4722347398e458bdfcf39006978f51604a991d158fe40e0` |
| `research_core/identity.py` | `54dfcb4edf239ef4824a9c4b22d279b436c713fc60bb5beeeee55af62e800c5c` |
| `research_core/normalization.py` | `43d113459b19328daadcfa65c3bb5a4048c031adaeb798c50b49cd40bade7f36` |
| `research_core/notebook.py` | `6ba058945b0c16cbff052e8817c8a16ec79cb1320d870d2611e66c69fc8278f0` |
| `research_core/profiles.py` | `1ae6126c2c33e23fce929228037450e544edf22fa65bad910a48115baf06e2ae` |
| `research_core/runner.py` | `1d3f3b0a08688d92fa2fa153d534b6aed4d4d487380b5072f7295a13bc814f11` |
| `research_core/strict_json.py` | `f6c7d1a41cde4c4791608a116450e89932c76df854438be72365a4f5a67f94a8` |
| `tests/__init__.py` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `tests/test_core.py` | `c273f8f7ca331cbd0d3ab17cd67b71c9db6abb2490cabd31060cdb77b2e2d670` |
| `tests/test_notebook.py` | `8dc10b0b4a7c2e7bdebd6b88cfe05d5f866e610e1bc718f9db7c1780fb91b02f` |

## Maintained adaptations

- [Core modules](../src/bigdata_project/core/) use the existing root package and build backend.
- Imports, assembled source, template Notebook code, and the console entry point use the maintained package namespace.
- The trusted runner rejects undeclared metrics and nonnumeric metric values.
- The maintained comparison entry point supports profile selection, reports its actual runtime, and exports an observed snapshot with unexecuted Notebook rerun cells.
- Imports and formatting follow the current Python checks. The original fixtures and their differing tokenization outputs remain intact.
- [Maintained tests](../tests/) cover the adopted contracts and the new profile and metric checks.

The trusted runner is not a security boundary for generated Python.
The syntax assembler does not authorize execution or enforce isolation.
Scientific judgment and execution authorization follow [WORKFLOW_CONTRACT.md](./WORKFLOW_CONTRACT.md), with the independent research constraints in [PLAN.md](./PLAN.md).
[RELEASE_GATE.md](./RELEASE_GATE.md) records the native core and DSH integration evidence separately.

## Continuation without the reference directory

[PLAN.md](./PLAN.md) owns the remaining requirements, research artifact contracts, Notebook cell sequence, research constraints, and P06–P10 work.
[Release gates](./RELEASE_GATE.md), [execution boundaries](./EXECUTION_BOUNDARY.md), [persistence](./PERSISTENCE.md), and [providers](./PROVIDERS.md) retain the acceptance and implementation contracts.
Local course materials in `criteria/` remain separate from the system; current course interpretation still requires confirmation.

The retired schemas and custom browser harness are not a second production API.
Their research requirements are retained in the plan. DSH now owns the harness, while the Python core owns domain semantics.
The reference examples were synthetic contracts and engineering runs, not real paper extractions, datasets, or live provider responses.
The maintained core and tests own those engineering behaviors, and current exports are generated from actual runs rather than copied historical notebooks.
The historical React instructions, old task prompts, and archived logs are not prerequisites for continuation.
