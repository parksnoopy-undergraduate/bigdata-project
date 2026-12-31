use leptos::prelude::*;

pub fn jupyter_help() -> impl IntoView {
    view! {
      <ol class="steps"><li>"When the comparison finishes, select "<strong>"Save notebook for Jupyter"</strong>" to download "<code>"comparison-jupyter.ipynb"</code>"."</li>
        <li><a href="https://jupyter.org/try-jupyter/lab/" target="_blank" rel="noopener noreferrer">"Open JupyterLite in a new tab"</a>", drag the downloaded notebook into the file browser on the left, then open it."</li>
        <li>"Select the Python (Pyodide) kernel and wait for its status to change to "<strong>"Idle"</strong>". Choose "<strong>"Run → Run All Cells"</strong>" to load the bundled runtime from the setup cell and rerun the comparison."</li></ol>
      <p class="note">"You can read saved results without running any cells. Rerunning requires Python 3.13 or later. JupyterLite is a separate site. Upload only the files you want to open there, never private configuration files."</p>
      <p class="note">"Editing or rerunning the notebook in JupyterLite does not change the comparison history here. Download a separate copy from JupyterLite to keep your changes."</p>
    }
}

pub fn example_results() -> impl IntoView {
    view! {
        <dl><dt>"Sort numbers"</dt><dd>"Compare Python’s built-in sort with insertion sort on the supplied lists of integers."</dd>
        <dt>"Extract unique words"</dt><dd>"Splitting on whitespace and extracting words handle punctuation differently, so the methods may match the reference answer on different cases."</dd>
        <dt>"Exact match rate"</dt><dd>"The fraction of cases where the entire output matched the reference answer. A score of 1.000 means every case matched."</dd></dl>
        <p>"Expand “Outputs by case, metrics and timing” to see individual outputs. Function call times are not a controlled benchmark."</p>
        <p>"These examples neither reproduce a published experiment nor establish accuracy on other data."</p>
    }
}

pub fn docs() -> impl IntoView {
    view! {
      <main class="docs-page" aria-labelledby="docs-title">
        <div class="intro"><p class="eyebrow">"User guide"</p><h1 id="docs-title" tabindex="-1">"Compare methods, ask questions and save results"</h1><p>"In Paper research, add your sources and data, review the evidence and approve a run plan. Use the built-in examples in the Comparison workspace to check your setup."</p></div>
        <section class="cell" aria-labelledby="docs-research"><h2 id="docs-research">"From paper to run history"</h2><ol class="steps">
          <li>"In "<strong>"Paper research"</strong>", create a study and add text or a PDF with extractable text. Redistribution of the original source is off by default."</li>
          <li>"Propose observations with exact quotes and page numbers. A human reviewer must accept or reject each observation. AI drafts require separate consent to use the model and are never accepted automatically."</li>
          <li>"Compare the two reported results and separately assess whether a controlled retest is feasible. Check the reasons given for missing or mismatched conditions."</li>
          <li>"Add your input cases, reference answers and at least two methods to the plan. Use built-in methods or reviewed Python code that defines "<code>"run(inputs)"</code>". Supported tasks include sorting numbers, extracting unique words and ranking search results."</li>
          <li>"Have a human reviewer check the full plan and code and approve the plan. Then use the separate run button. Code runs in an isolated Linux environment, and an external evaluator scores the results. Changes to the code, inputs or evaluator invalidate the approval."</li>
          <li>"Check the outputs, failures, evaluation and run environment. Verify the saved outputs independently. Importing a notebook does not run its cells or grant permission to run code based on imported approvals."</li></ol><p>"Reopen a study with its session ID. Literature searches retrieve only bibliographic metadata from Crossref. A successful task does not establish scientific validity or prove that you reproduced the paper’s results."</p></section>
        <section class="cell" aria-labelledby="docs-start"><h2 id="docs-start">"Start a comparison"</h2><ol class="steps">
          <li>"In the "<strong>"Comparison workspace"</strong>", choose a "<strong>"Comparison task"</strong>"."</li>
          <li>"Select "<strong>"Compare without AI"</strong>", then "<strong>"Run comparison"</strong>". For an AI explanation, select "<strong>"Compare with AI"</strong>", then "<strong>"Run comparison with AI"</strong>"."</li>
          <li>"Open "<strong>"Chat with AI"</strong>" to see messages and tool activity. Type your follow-up and press Enter to send or Shift+Enter for a new line. During a run, you can queue a message or use it to redirect the AI."</li>
          <li>"When the status reads "<strong>"Completed"</strong>", review "<strong>"Comparison results"</strong>", "<strong>"Rerun in Python"</strong>" and "<strong>"Observed output"</strong>" below. The AI’s explanation is separate from the measurements."</li>
          <li>"Select "<strong>"Stop"</strong>" to end a run. You can then start a new comparison."</li></ol>
          <p>"Opening the User guide does not interrupt a comparison. Return to the Comparison workspace to check progress."</p><p>"Try specific questions such as “How do these methods differ in simple terms?”, “Which cases produced different results?” or “What can’t we conclude from these results?” You can’t rerun a completed comparison in the same chat. For fresh measurements, start a new comparison with the run button."</p></section>
        <section class="cell" aria-labelledby="docs-results"><h2 id="docs-results">"How to read the results"</h2>{example_results()}</section>
        <section class="cell" aria-labelledby="docs-saved"><h2 id="docs-saved">"Save and reopen results"</h2><p>"The local server stores run history. Your browser remembers the last chat for each task. Refreshing loads the history without rerunning the comparison or sending another AI request."</p><p>"Closing or refreshing the page does not stop a server task. Select "<strong>"Stop"</strong>" to end it. Saved chat links won’t be available if you switch browsers or ports or clear browser storage. Save any results you need to a file."</p><dl>
          <dt>"Save notebook"</dt><dd>"Saves observed results and unexecuted code for rerunning the comparison in "<code>"comparison.ipynb"</code>". Rerunning requires the original environment."</dd><dt>"Save notebook for Jupyter"</dt><dd>"Includes a setup cell with a verified runtime package for rerunning in another environment. The setup cell has not run when you save the notebook."</dd><dt>"Save run history as JSON"</dt><dd>"Saves a structured comparison record for use in other tools. You can’t reopen the file here yet."</dd></dl></section>
        <section class="cell" aria-labelledby="docs-jupyter"><h2 id="docs-jupyter">"Open a notebook online"</h2>{jupyter_help()}</section>
        <section class="cell" aria-labelledby="docs-config"><h2 id="docs-config">"How the app uses AI"</h2><p>"The app uses the free model configured on the server. Select "<strong>"Run comparison with AI"</strong>" to start. Each follow-up message sends a new AI request. The model can take up to two steps per message. The initial comparison has a two-minute time limit. The app does not automatically retry failed requests."</p><p>"If the comparison fails, no results table appears, even if the AI describes results. In Paper research, model drafts, human review, plan approval and permission to run code are separate. Never paste reference answers or private data into AI chat."</p></section>
        <section class="cell" aria-labelledby="docs-recovery"><h2 id="docs-recovery">"Troubleshooting"</h2><ul class="steps"><li><strong>"Failed:"</strong>" Check the error message and "<strong>"Run history"</strong>". If required files failed to load, check your connection and try again."</li><li><strong>"Runtime integrity error:"</strong>" Refresh the page rather than bypassing verification. If the exact runtime package for an earlier run is unavailable, you may not be able to save it for Jupyter. Save a standard notebook or run a new comparison."</li><li><strong>"Interrupted:"</strong>" The server stopped before the task finished. Save any available output and start a new run when ready."</li><li><strong>"Connection failed:"</strong>" Open the sign-in URL shown at server startup, then select "<strong>"Refresh run status"</strong>". Don’t keep pressing the run button if you’re unsure whether the task started."</li><li><strong>"Can’t open JupyterLite:"</strong>" Keep the downloaded notebook and try again later, or open it in a local Jupyter installation with Python 3.13 or later."</li></ul></section>
      </main>
    }
}
