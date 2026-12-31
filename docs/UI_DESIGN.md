# Experiment interface

The paper-to-comparison application uses a light, flat, reading-oriented interface.  
The visual contract applies to the application shell, paper form, plan review, results and experiment records; the embedded DSH conversation retains its own interface.  

## Visual contract

- Warm white `#FAFAF9` background; teal `#006C63` actions and warm black `#1C1917` text.
- Surface `#F5F5F4`, hover surface `#EFEDEB`, and hairline borders `#E7E5E4` / `#D6D3D1`.
- Desktop pages use 80% of the viewport width. Keep the 680px measure for prose, not charts or tables. Tablet and phone layouts use compact gutters.
- Show one study section at a time with a persistent page selector, count and previous/next controls. Home beside the title returns to paper input without resetting the study or stopping work. Left/right and Page Up/Down change pages outside editable fields and scrollable tables. Overflow stays inside a page.
- Page through claims, individual methods, parameter rows and results within the selected section. Start Review at the active A2UI v0.9 EvidenceReview decision or blocker. Prev and Next browse all individual items, including completed decisions and notes, without changing decisions. Show decision controls only on the active group and state the affected item range. Keep the paper excerpt on the left and the matching DSH extraction on the right for claims, methods, settings, results and review, including in portrait. Label missing evidence explicitly, and page related items under one group decision. Emphasis on percentages is not an evidence verdict. Never hide a required decision behind approval.
- Preserve mathematical symbols and their local definitions verbatim in extractions. Never infer indices, accents, aliases or equivalent rewrites from plain text. Render delimited LaTeX and captured arXiv math annotations locally, keeping the cited text and DSH interpretation independent. Fit equations within the available column without a nested scrollbar.
- During review, continuing excludes unsupported claims from evidence for the entire displayed group. Pausing prevents approval until the user returns. Neither decision grants GPU approval.
- Open DSH chat in a modal over the current study, never a study page. Start with both native sidebars collapsed; leave manual toggles alone while the modal is open. Closing restores the section and item without navigation.
- Progress and the chat header share a workflow indicator driven by study status, source coverage and the current role, not the selected page or elapsed time. Show the current stage and position even in portrait. Corrections can return to earlier stages; a stopped run must not look complete.
- Keep Ask DSH fixed at the bottom right. Opening or closing it must not move or resize the workspace. Send the selected item's context only on an explicit question, fork a read-only DSH chat per study revision and individual finding (including each related item), and resume only that chat when returning in the same tab. Never inherit planner, main chat or sibling messages. Keep drafts and late responses isolated. Long replies use page controls.
- Offer manual continuation after a planning stream interruption only when the host marks the checkpoint resumable. Keep the same study and saved fields. Resuming does not approve execution.
- Present progress and token splits as labeled bars with exact counts, and experimental values as tables. Never invent a denominator for missing data.
- Local Libre Baskerville headings, Inter body/UI text and Source Code Pro logs; system fonts provide fallback glyphs for quoted material.
- Body text at 17px with 1.8 line height; introductory text at 20px. Metadata and tables use the smaller reading/UI sizes.
- Only regular 400 and bold 700 weights are used. Shared bold emphasis also serves controls, avoiding a third visible weight.
- Square corners, no gradients, no illustrations and no decorative shadows. Keyboard focus is the sole shadow-ring exception.
- Filled stone primary actions, quiet transparent secondary actions, and red only for errors or destructive cancellation.
- At least 48px-high buttons and inputs, visible keyboard focus, native form labels, and linked error/helper text.
- Mobile controls stack vertically; wide tables and logs scroll locally instead of widening the document.
- The supplied light palette is retained even when the operating system requests dark mode. Forced-colors mode keeps native contrast and visible control boundaries.

## Owners and verification

`ui/experiment.css` owns the shared tokens and responsive component styling.  
`ui/src/study.rs` owns paper input, arbitrary method lists, evidence-linked settings, implementation review, digest-bound approval and measured comparisons.  
`ui/fonts/SOURCES.md` records the local font origins and accompanying unmodified licenses.  

After rebuilding with Trunk, exercise the actual authenticated app without submitting another live model request.  
Check initial, failed, plan-review, progress and result states; check native controls and scrollable tables at portrait, tablet and desktop widths.  
Keep display-only test fixtures separate from persisted scientific results, and do not call a design preview a completed training run.  
