//! Llama checkpoint execution with frozen pretrained weights and trainable adapters.
//! Tensor layout is [input, output]; DoRA therefore normalizes dimension zero.
use anyhow::{Context, Result, ensure};
use burn::{
    module::{Module, Param},
    tensor::{
        Bool, Device, Distribution, Int, Tensor, TensorData,
        activation::{silu, softmax},
    },
};
use half::{bf16, f16};
use safetensors::{Dtype, SafeTensors};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Lora,
    Dora,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Config {
    pub hidden_size: usize,
    pub intermediate_size: usize,
    pub num_hidden_layers: usize,
    pub num_attention_heads: usize,
    pub num_key_value_heads: usize,
    pub vocab_size: usize,
    pub rms_norm_eps: f64,
    pub rope_theta: f64,
    pub tie_word_embeddings: bool,
    pub hidden_act: String,
    pub model_type: String,
}

pub struct Weights<'a>(pub SafeTensors<'a>, pub Device);
impl Weights<'_> {
    pub fn tensor<const D: usize>(&self, name: &str, shape: [usize; D]) -> Result<Tensor<D>> {
        let view = self
            .0
            .tensor(name)
            .with_context(|| format!("missing checkpoint tensor {name}"))?;
        ensure!(
            view.shape() == shape,
            "checkpoint shape mismatch for {name}: {:?} != {:?}",
            view.shape(),
            shape
        );
        let values: Vec<f32> = match view.dtype() {
            Dtype::BF16 => view
                .data()
                .chunks_exact(2)
                .map(|x| bf16::from_bits(u16::from_le_bytes([x[0], x[1]])).to_f32())
                .collect(),
            Dtype::F16 => view
                .data()
                .chunks_exact(2)
                .map(|x| f16::from_bits(u16::from_le_bytes([x[0], x[1]])).to_f32())
                .collect(),
            Dtype::F32 => view
                .data()
                .chunks_exact(4)
                .map(|x| f32::from_le_bytes([x[0], x[1], x[2], x[3]]))
                .collect(),
            other => anyhow::bail!("unsupported checkpoint dtype {other:?}"),
        };
        ensure!(
            values.iter().all(|x| x.is_finite()),
            "non-finite checkpoint tensor {name}"
        );
        Ok(Tensor::from_data(TensorData::new(values, shape), &self.1))
    }
}

#[derive(Module, Debug)]
pub struct Projection {
    #[module(skip)]
    pub base: Tensor<2>,
    pub a: Option<Param<Tensor<2>>>,
    pub b: Option<Param<Tensor<2>>>,
    pub magnitude: Option<Param<Tensor<1>>>,
    #[module(skip)]
    scale: f64,
    #[module(skip)]
    dropout: f64,
}
impl Projection {
    fn load(
        weights: &Weights<'_>,
        path: &str,
        input: usize,
        output: usize,
        adapter: Option<(Method, usize, f64, f64)>,
    ) -> Result<Self> {
        let base = weights
            .tensor(&format!("{path}.weight"), [output, input])?
            .transpose();
        Ok(Self::from_weight(base, adapter))
    }
    pub fn from_weight(base: Tensor<2>, adapter: Option<(Method, usize, f64, f64)>) -> Self {
        let [input, output] = base.dims();
        let device = base.device();
        let (a, b, magnitude, scale, dropout) = match adapter {
            Some((method, rank, alpha, dropout)) => {
                // Kaiming uniform A and zero B, matching the paper's pretrained initialization.
                let bound = (1.0 / input as f64).sqrt();
                (
                    Some(Param::from_tensor(Tensor::random(
                        [input, rank],
                        Distribution::Uniform(-bound, bound),
                        &device,
                    ))),
                    Some(Param::from_tensor(Tensor::zeros([rank, output], &device))),
                    (method == Method::Dora).then(|| {
                        Param::from_tensor(
                            base.clone()
                                .powf_scalar(2.0)
                                .sum_dim(0)
                                .sqrt()
                                .reshape([output]),
                        )
                    }),
                    alpha / rank as f64,
                    dropout,
                )
            }
            None => (None, None, None, 0.0, 0.0),
        };
        Self {
            base,
            a,
            b,
            magnitude,
            scale,
            dropout,
        }
    }
    pub fn forward(&self, x: Tensor<3>, train: bool) -> Tensor<3> {
        let base = x.clone().matmul(self.base.clone().unsqueeze::<3>());
        let (Some(a), Some(b)) = (&self.a, &self.b) else {
            return base;
        };
        let update_input = if train && self.dropout > 0.0 {
            let keep = 1.0 - self.dropout;
            let mask =
                Tensor::<3>::random(x.shape(), Distribution::Bernoulli(keep), &x.device()) / keep;
            x * mask
        } else {
            x
        };
        let update = update_input
            .clone()
            .matmul(a.val().unsqueeze::<3>())
            .matmul(b.val().unsqueeze::<3>())
            * self.scale;
        if let Some(magnitude) = &self.magnitude {
            // Eq. 5; detach the denominator as specified in section 4.3 / Eq. 11.
            let direction = self.base.clone() + a.val().matmul(b.val()) * self.scale;
            let norm = direction
                .powf_scalar(2.0)
                .sum_dim(0)
                .sqrt()
                .clamp_min(1e-12)
                .detach();
            let factor = magnitude.val().unsqueeze::<2>() / norm;
            let factor = factor.unsqueeze::<3>();
            let dropped_base = update_input.matmul(self.base.clone().unsqueeze::<3>());
            base + dropped_base * (factor.clone() - 1.0) + update * factor
        } else {
            base + update
        }
    }
}

#[derive(Module, Debug)]
pub struct Block {
    pub q: Projection,
    pub k: Projection,
    pub v: Projection,
    pub o: Projection,
    pub gate: Projection,
    pub up: Projection,
    pub down: Projection,
    #[module(skip)]
    input_norm: Tensor<1>,
    #[module(skip)]
    post_norm: Tensor<1>,
}

#[derive(Module, Debug)]
pub struct Llama {
    pub blocks: Vec<Block>,
    #[module(skip)]
    embedding: Tensor<2>,
    #[module(skip)]
    norm: Tensor<1>,
    #[module(skip)]
    head: Tensor<2>,
    #[module(skip)]
    pub config: Config,
}
impl Llama {
    pub fn load(
        bytes: &[u8],
        config: Config,
        method: Method,
        rank: usize,
        alpha: f64,
        dropout: f64,
        targets: &[String],
        device: &Device,
    ) -> Result<Self> {
        ensure!(
            config.model_type == "llama" && config.hidden_act == "silu",
            "only Llama/SwiGLU checkpoints are supported"
        );
        ensure!(
            config.hidden_size % config.num_attention_heads == 0
                && config.num_attention_heads % config.num_key_value_heads == 0,
            "invalid attention dimensions"
        );
        let w = Weights(SafeTensors::deserialize(bytes)?, device.clone().inner());
        let h = config.hidden_size;
        let kv = h / config.num_attention_heads * config.num_key_value_heads;
        let mut blocks = Vec::new();
        for i in 0..config.num_hidden_layers {
            let p = format!("model.layers.{i}");
            let load = |group: &str, name: &str, input, output| {
                Projection::load(
                    &w,
                    &format!("{p}.{group}.{name}"),
                    input,
                    output,
                    targets
                        .iter()
                        .any(|t| t == name)
                        .then_some((method, rank, alpha, dropout)),
                )
            };
            let mut block = Block {
                q: load("self_attn", "q_proj", h, h)?,
                k: load("self_attn", "k_proj", h, kv)?,
                v: load("self_attn", "v_proj", h, kv)?,
                o: load("self_attn", "o_proj", h, h)?,
                gate: load("mlp", "gate_proj", h, config.intermediate_size)?,
                up: load("mlp", "up_proj", h, config.intermediate_size)?,
                down: load("mlp", "down_proj", config.intermediate_size, h)?,
                input_norm: w.tensor(&format!("{p}.input_layernorm.weight"), [h])?,
                post_norm: w.tensor(&format!("{p}.post_attention_layernorm.weight"), [h])?,
            };
            // Base tensors remain inference-only. Only adapter Params enter the optimizer/record.
            block = block.to_device(device).train();
            blocks.push(block);
        }
        let embedding = w.tensor("model.embed_tokens.weight", [config.vocab_size, h])?;
        let head = if config.tie_word_embeddings {
            embedding.clone()
        } else {
            w.tensor("lm_head.weight", [config.vocab_size, h])?
        };
        let norm = w.tensor("model.norm.weight", [h])?;
        let model = Self {
            blocks,
            embedding,
            head,
            norm,
            config,
        };
        ensure!(
            model.num_params() > 0,
            "no trainable adapter matched the plan"
        );
        Ok(model)
    }
    fn rms(&self, x: Tensor<3>, weight: Tensor<1>) -> Tensor<3> {
        let variance = x.clone().powf_scalar(2.0).mean_dim(2);
        x / (variance + self.config.rms_norm_eps).sqrt() * weight.unsqueeze::<3>()
    }
    fn rope(&self, x: Tensor<4>) -> Tensor<4> {
        let [_, _, seq, dim] = x.dims();
        let half = dim / 2;
        let mut cos = Vec::with_capacity(seq * dim);
        let mut sin = Vec::with_capacity(seq * dim);
        for pos in 0..seq {
            for k in 0..dim {
                let angle = pos as f64
                    / self
                        .config
                        .rope_theta
                        .powf((2 * (k % half)) as f64 / dim as f64);
                cos.push(angle.cos() as f32);
                sin.push(angle.sin() as f32);
            }
        }
        let rotated = Tensor::cat(
            vec![
                x.clone()
                    .slice([0..1, 0..x.dims()[1], 0..seq, half..dim])
                    .neg(),
                x.clone().slice([0..1, 0..x.dims()[1], 0..seq, 0..half]),
            ],
            3,
        );
        x.clone() * Tensor::from_data(TensorData::new(cos, [1, 1, seq, dim]), &x.device())
            + rotated * Tensor::from_data(TensorData::new(sin, [1, 1, seq, dim]), &x.device())
    }
    pub fn forward(&self, ids: Tensor<2, Int>, train: bool) -> Tensor<3> {
        let [batch, seq] = ids.dims();
        let h = self.config.hidden_size;
        let nh = self.config.num_attention_heads;
        let nk = self.config.num_key_value_heads;
        let dim = h / nh;
        let mut x = burn::tensor::module::embedding(self.embedding.clone(), ids);
        let mask = Tensor::<4, Bool>::from_data(
            TensorData::new(
                (0..seq)
                    .flat_map(|i| (0..seq).map(move |j| j > i))
                    .collect::<Vec<_>>(),
                [1, 1, seq, seq],
            ),
            &x.device(),
        );
        for block in &self.blocks {
            let input = self.rms(x.clone(), block.input_norm.clone());
            let q = self.rope(
                block
                    .q
                    .forward(input.clone(), train)
                    .reshape([batch, seq, nh, dim])
                    .swap_dims(1, 2),
            );
            let k = self.rope(
                block
                    .k
                    .forward(input.clone(), train)
                    .reshape([batch, seq, nk, dim])
                    .swap_dims(1, 2),
            );
            let v = block
                .v
                .forward(input, train)
                .reshape([batch, seq, nk, dim])
                .swap_dims(1, 2);
            let repeat = |t: Tensor<4>| {
                t.reshape([batch, nk, 1, seq, dim])
                    .expand([batch, nk, nh / nk, seq, dim])
                    .reshape([batch, nh, seq, dim])
            };
            let scores = (q.matmul(repeat(k).transpose()) / (dim as f64).sqrt())
                .mask_fill(mask.clone(), -1e9);
            let context = softmax(scores, 3)
                .matmul(repeat(v))
                .swap_dims(1, 2)
                .reshape([batch, seq, h]);
            x = x + block.o.forward(context, train);
            let input = self.rms(x.clone(), block.post_norm.clone());
            x = x + block.down.forward(
                silu(block.gate.forward(input.clone(), train)) * block.up.forward(input, train),
                train,
            );
        }
        self.rms(x, self.norm.clone())
            .matmul(self.head.clone().transpose().unsqueeze::<3>())
    }
}
