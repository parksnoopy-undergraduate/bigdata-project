//! Hardware-only native Burn worker. JSON lines are measured events, never model text.
mod assets;
mod model;
use anyhow::{Context, Result, ensure};
use burn::{
    module::Module,
    optim::{AdamWConfig, GradientsAccumulator, GradientsParams},
    tensor::{Device, DeviceKind, Int, Tensor, TensorData, activation::log_softmax},
};
use model::{Llama, Method};
use rand::{SeedableRng, seq::SliceRandom};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::Instant,
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    schema_version: u32,
    paper_url: String,
    paper_sha256: String,
    rank: usize,
    alpha: f64,
    dropout: f64,
    lr_lora: f64,
    lr_dora: f64,
    batch_size: usize,
    epochs: usize,
    warmup_steps: usize,
    target_modules: Vec<String>,
    seed: u64,
    max_steps: usize,
    sequence_length: usize,
    eval_cases: usize,
}
impl Plan {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.schema_version == 1 && self.paper_url == "https://arxiv.org/html/2402.09353v6",
            "unsupported paper/plan version"
        );
        ensure!(
            self.paper_sha256.len() == 64
                && self.paper_sha256.bytes().all(|v| v.is_ascii_hexdigit()),
            "invalid paper digest"
        );
        ensure!(
            (1..=64).contains(&self.rank)
                && self.alpha.is_finite()
                && (0.0..=128.0).contains(&self.alpha)
                && self.alpha > 0.0,
            "invalid adapter dimensions"
        );
        ensure!(
            self.dropout.is_finite() && (0.0..0.5).contains(&self.dropout),
            "invalid dropout"
        );
        ensure!(
            [self.lr_lora, self.lr_dora]
                .iter()
                .all(|v| v.is_finite() && *v > 0.0 && *v <= 0.01),
            "invalid learning rates"
        );
        ensure!(
            (1..=64).contains(&self.batch_size) && (1..=10).contains(&self.epochs),
            "invalid batch/epoch count"
        );
        ensure!(
            (1..=2048).contains(&self.max_steps)
                && (16..=256).contains(&self.sequence_length)
                && (1..=64).contains(&self.eval_cases),
            "unbounded runtime plan"
        );
        let allowed = [
            "q_proj",
            "k_proj",
            "v_proj",
            "o_proj",
            "up_proj",
            "down_proj",
            "gate_proj",
        ];
        ensure!(
            !self.target_modules.is_empty()
                && self.target_modules.len() <= allowed.len()
                && self
                    .target_modules
                    .iter()
                    .all(|v| allowed.contains(&v.as_str())),
            "unsupported adapter target"
        );
        Ok(())
    }
}

fn emit(value: Value) -> Result<()> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value)?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}
fn atomic_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let next = path.with_extension("json.part");
    fs::write(&next, serde_json::to_vec_pretty(value)?)?;
    fs::rename(next, path)?;
    Ok(())
}

fn hardware() -> Result<(Device, Value)> {
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    desc.backends = wgpu::Backends::VULKAN;
    let instance = wgpu::Instance::new(desc);
    let adapters = pollster::block_on(instance.enumerate_adapters(wgpu::Backends::VULKAN));
    let selected = adapters
        .iter()
        .find(|a| a.get_info().device_type == wgpu::DeviceType::DiscreteGpu)
        .or_else(|| {
            adapters
                .iter()
                .find(|a| a.get_info().device_type == wgpu::DeviceType::IntegratedGpu)
        })
        .context(
            "a physical Vulkan GPU is required; software/CPU adapters are not training devices",
        )?;
    let info = selected.get_info();
    let kind = if info.device_type == wgpu::DeviceType::DiscreteGpu {
        DeviceKind::DiscreteGpu(0)
    } else {
        DeviceKind::IntegratedGpu(0)
    };
    let device = Device::vulkan(kind).autodiff();
    Ok((
        device,
        json!({"name":info.name,"backend":"vulkan","type":format!("{:?}",info.device_type),"cpu_fallback":false}),
    ))
}

fn causal_loss(
    model: &Llama,
    tokens: &[i32],
    sequence: usize,
    train: bool,
    device: &Device,
) -> Tensor<1> {
    let used = tokens.len() - 1;
    let mut input = vec![0i32; sequence];
    let mut target = vec![0i32; sequence];
    let mut mask = vec![0f32; sequence];
    input[..used].copy_from_slice(&tokens[..used]);
    target[..used].copy_from_slice(&tokens[1..]);
    mask[..used].fill(1.0);
    let ids = Tensor::<2, Int>::from_data(TensorData::new(input, [1, sequence]), device);
    let labels = Tensor::<3, Int>::from_data(TensorData::new(target, [1, sequence, 1]), device);
    let logits = model.forward(ids, train);
    let token_nll = log_softmax(logits, 2)
        .gather(2, labels)
        .reshape([sequence])
        .neg();
    (token_nll * Tensor::from_data(TensorData::new(mask, [sequence]), device)).sum() / used as f64
}

fn evaluate(
    model: &Llama,
    data: &[(String, Vec<Vec<i32>>)],
    sequence: usize,
    device: &Device,
) -> Result<Value> {
    let model = model.valid();
    let mut output = serde_json::Map::new();
    for (name, rows) in data {
        let mut sum = 0.0;
        for row in rows {
            let loss = causal_loss(&model, row, sequence, false, &device.clone().inner())
                .into_scalar::<f32>();
            ensure!(loss.is_finite(), "non-finite evaluation loss");
            sum += f64::from(loss);
        }
        output.insert(
            name.clone(),
            json!({"mean_causal_nll":sum / rows.len() as f64,"cases":rows.len()}),
        );
    }
    Ok(Value::Object(output))
}

fn run(directory: &Path, verify: bool) -> Result<()> {
    let mut plan: Plan = serde_json::from_slice(&fs::read(directory.join("plan.json"))?)?;
    plan.validate()?;
    if verify {
        plan.max_steps = 1;
        plan.batch_size = 1;
        plan.sequence_length = 16;
        plan.eval_cases = 1;
    }
    let (device, gpu) = hardware()?;
    emit(json!({"kind":"hardware","gpu":gpu,"verification":verify}))?;
    let cache = directory
        .parent()
        .context("run directory needs a parent")?
        .join("cache");
    let mut assets = assets::Assets::new(&cache)?;
    let (weights, config, tokenizer) = assets.model()?;
    let mut rows = assets.dataset(
        "ft-training_set/commonsense_170k.json",
        "commonsense_170k.json",
    )?;
    assets.get(
        "DATA_LICENSE",
        &format!(
            "https://raw.githubusercontent.com/AGI-Edgerunners/LLM-Adapters/{}/DATA_LICENSE",
            assets::DATA_REVISION
        ),
        None,
    )?;
    let all_names = assets::TASKS;
    let mut evaluation = Vec::new();
    for name in if verify {
        &all_names[..1]
    } else {
        &all_names[..]
    } {
        let test = assets.dataset(
            &format!("dataset/{name}/test.json"),
            &format!("{name}.test.json"),
        )?;
        let encoded = test
            .iter()
            .take(plan.eval_cases)
            .map(|v| v.encode(&tokenizer, plan.sequence_length))
            .collect::<Result<Vec<_>>>()?;
        evaluation.push((name.to_string(), encoded));
    }
    let dataset_rows = rows.len();
    rows.shuffle(&mut rand::rngs::StdRng::seed_from_u64(plan.seed));
    let maximum = plan.max_steps.min(
        dataset_rows
            .saturating_mul(plan.epochs)
            .div_ceil(plan.batch_size),
    );
    let local_warmup = plan.warmup_steps.min(maximum / 10);
    let training = rows
        .iter()
        .cycle()
        .take(maximum * plan.batch_size)
        .map(|v| v.encode(&tokenizer, plan.sequence_length))
        .collect::<Result<Vec<_>>>()?;
    drop(rows);
    let protocol = json!({"kind":"protocol","paper_url":plan.paper_url,"paper_sha256":plan.paper_sha256,
        "model":assets::MODEL,"model_revision":assets::MODEL_REVISION,"config":config,"gpu":gpu,"plan":plan,
        "dataset_rows":dataset_rows,"data_revision":assets::DATA_REVISION,"assets":assets.manifest,
        "effective_warmup_steps":local_warmup,"lr_scheduler":"linear","scheduler_horizon":maximum,
        "learning_rate_policy":"If the paper does not report LoRA's LR, the host explicitly uses DoRA's LR for both methods; that fallback is not a paper-reported value.",
        "claim":"hardware-adapted comparison, not reproduction of paper benchmark scores",
        "adjustments":["The paper's original LLaMA checkpoint requires separate access; automatically use the public Apache-2.0 Llama-architecture SmolLM2-135M pretrained checkpoint.","Use microbatch 1 and gradient accumulation to preserve the extracted effective batch size.","Bound context, optimizer updates and held-out cases for local GPU execution; both methods receive identical completed updates and data.","Report held-out causal NLL, not the paper's generated-answer accuracy or its full-test aggregate.","Use a pinned Alpaca prompt; train on all non-padding causal tokens; retain response-tail context when truncating.","FP32 compute, AdamW epsilon 1e-8, weight decay zero and a fixed seed are runtime choices, not unreported paper claims."],"verification":verify});
    atomic_json(&directory.join("execution.json"), &protocol)?;
    emit(protocol)?;
    let mut measured = Vec::new();
    for method in [Method::Lora, Method::Dora] {
        device.seed(plan.seed);
        emit(json!({"kind":"loading","method":method}))?;
        let mut model = Llama::load(
            &weights,
            config.clone(),
            method,
            plan.rank,
            plan.alpha,
            plan.dropout,
            &plan.target_modules,
            &device,
        )?;
        let before = evaluate(&model, &evaluation, plan.sequence_length, &device)?;
        let mut optimizer = AdamWConfig::new()
            .with_epsilon(1e-8)
            .with_weight_decay(0.0)
            .init();
        let mut accumulator = GradientsAccumulator::new();
        let started = Instant::now();
        let mut losses = Vec::new();
        for step in 0..maximum {
            ensure!(
                !directory.join("cancel").exists(),
                "cancelled by user; no completed comparison is asserted"
            );
            let mut observed = 0.0;
            for micro in 0..plan.batch_size {
                let tokens = &training[step * plan.batch_size + micro];
                let loss = causal_loss(&model, tokens, plan.sequence_length, true, &device);
                let value = loss.clone().into_scalar::<f32>();
                ensure!(value.is_finite(), "non-finite training loss");
                observed += f64::from(value) / plan.batch_size as f64;
                let gradients =
                    GradientsParams::from_grads((loss / plan.batch_size as f64).backward(), &model);
                ensure!(
                    !gradients.is_empty(),
                    "training produced no adapter gradients"
                );
                accumulator.accumulate(&model, gradients);
                emit(
                    json!({"kind":"microstep","method":method,"step":step + 1,"micro":micro + 1,"batch_size":plan.batch_size,"loss":value}),
                )?;
            }
            let base_lr = if method == Method::Lora {
                plan.lr_lora
            } else {
                plan.lr_dora
            };
            let multiplier = if step < local_warmup {
                (step + 1) as f64 / local_warmup as f64
            } else {
                (maximum - step) as f64 / (maximum - local_warmup).max(1) as f64
            };
            let lr = base_lr * multiplier;
            model = optimizer.step(lr, model, accumulator.grads());
            losses.push(observed);
            emit(
                json!({"kind":"step","method":method,"step":step + 1,"loss":observed,"lr":lr,"elapsed_seconds":started.elapsed().as_secs_f64()}),
            )?;
        }
        let elapsed = started.elapsed().as_secs_f64();
        let label = match method {
            Method::Lora => "lora",
            Method::Dora => "dora",
        };
        let checkpoint = directory.join(format!("{label}.burnpack"));
        model.clone().into_record().save(&checkpoint)?;
        model = model.try_load_record(burn::store::ModuleRecord::load(&checkpoint)?)?;
        let after = evaluate(&model, &evaluation, plan.sequence_length, &device)?;
        let adapter_energy = model
            .blocks
            .iter()
            .flat_map(|b| [&b.q, &b.k, &b.v, &b.o, &b.gate, &b.up, &b.down])
            .find_map(|p| p.b.as_ref())
            .context("no trainable B parameter")?
            .val()
            .powf_scalar(2.0)
            .sum()
            .into_scalar::<f32>();
        ensure!(
            adapter_energy.is_finite() && adapter_energy > 0.0,
            "optimizer did not change the initially zero adapter B"
        );
        let checkpoint_sha256 = format!("{:x}", Sha256::digest(fs::read(&checkpoint)?));
        optimizer
            .to_record()
            .save(directory.join(format!("{label}.optimizer.burnpack")))?;
        let result = json!({"kind":"method_result","method":method,"steps":losses.len(),"trainable_parameters":model.num_params(),"adapter_b_squared_norm":adapter_energy,"losses":losses,"training_seconds":elapsed,"before":before,"after":after,"checkpoint":format!("{label}.burnpack"),"checkpoint_sha256":checkpoint_sha256,"checkpoint_reloaded":true,"optimizer":format!("{label}.optimizer.burnpack")});
        atomic_json(&directory.join(format!("{label}.json")), &result)?;
        emit(result.clone())?;
        measured.push(result);
        drop(model);
        drop(optimizer);
    }
    let result = json!({"kind":"completed","methods":measured,"gpu":gpu,"paired_steps":maximum,"verification":verify,"paper_reproduction":false});
    atomic_json(&directory.join("result.json"), &result)?;
    emit(result)
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.as_slice() == ["--hardware"] {
        return emit(hardware()?.1);
    }
    if args.as_slice() == ["--implementation"] {
        return emit(
            json!({"model_sha256":format!("{:x}",Sha256::digest(include_bytes!("model.rs")))}),
        );
    }
    if let [flag, directory] = args.as_slice() {
        if flag == "--prepare" || flag == "--prepare-verification" {
            let path = Path::new(directory);
            let cache = path
                .parent()
                .context("run directory needs a parent")?
                .join("cache");
            assets::Assets::new(&cache)?.prepare(flag == "--prepare-verification")?;
            return emit(json!({"kind":"assets_prepared"}));
        }
    }
    let (flag, path) = match args.as_slice() {
        [flag, path] if flag == "--run" || flag == "--verify-training" => {
            (flag, PathBuf::from(path))
        }
        _ => anyhow::bail!(
            "usage: adapter-training --run RUN_DIRECTORY | --verify-training RUN_DIRECTORY | --hardware"
        ),
    };
    if let Err(error) = run(&path, flag == "--verify-training") {
        emit(json!({"kind":"failed","error":format!("{error:#}")}))?;
        return Err(error);
    }
    Ok(())
}
