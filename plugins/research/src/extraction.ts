//! Repairable extraction strategy; source admission and citations stay host-owned.
import type { Block } from "./paper.js";

export function extract(input: { section: string; blocks: Block[] }) {
  const blocks = input.blocks;

  const selected = input.section === "hyperparameters"
    ? blocks.filter(b => /Table 8:|hyperparameter|warmup/iu.test(b.text))
    : input.section === "method"
      ? blocks.filter(b => /decompos|detach|norm|magnitude|initializ/iu.test(b.text))
      : input.section === "experiments"
        ? blocks.filter(b => /commonsense|LLaMA|batch size|AdamW|170K/iu.test(b.text))
        : blocks.slice(0, 12);

  return {
    ids: selected.slice(0, 35).map(b => b.id),
    maxTokens: 16000,
    instructions: "Use paper_read to extract the shared rank, alpha, dropout, batch size, epochs, warmup, targets and the DoRA learning rate for standard DoRA (not DoRA†) from the LLaMA-7B column of Table 8. Submit paper_experiment_plan. Check the decomposition formula, main claims, model, data, optimizer and scheduler against the paper. Copy each quote verbatim as a contiguous substring of its source_id block. List unreported values in missing_parameters. Explain in English.",
  };
}
