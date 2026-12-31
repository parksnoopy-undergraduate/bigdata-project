//! Bounded, revision-pinned public assets and deterministic dataset preparation.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tokenizers::Tokenizer;

pub const MODEL: &str = "HuggingFaceTB/SmolLM2-135M";
pub const MODEL_REVISION: &str = "93efa2f097d58c2a74874c7e644dbc9b0cee75a2";
pub const DATA_REVISION: &str = "816657208af4db747803f87ba40a4c71383fed7a";
pub const TASKS: [&str; 8] = [
    "boolq",
    "piqa",
    "social_i_qa",
    "hellaswag",
    "winogrande",
    "ARC-Easy",
    "ARC-Challenge",
    "openbookqa",
];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Asset {
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
}
pub struct Assets {
    pub root: PathBuf,
    pub manifest: Vec<Asset>,
    client: reqwest::blocking::Client,
}
impl Assets {
    pub fn new(root: &Path) -> Result<Self> {
        fs::create_dir_all(root)?;
        Ok(Self {
            root: root.into(),
            manifest: Vec::new(),
            client: reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(20))
                .timeout(Duration::from_secs(900))
                .user_agent("paper-adapter-training/0.1")
                .build()?,
        })
    }
    pub fn get(&mut self, name: &str, url: &str, expected: Option<&str>) -> Result<PathBuf> {
        ensure!(
            !name.contains('/') && !name.contains('\\'),
            "unsafe cache filename"
        );
        let target = self.root.join(name);
        let receipt = self.root.join(format!("{name}.asset.json"));
        let hash_file = |p: &Path| -> Result<(String, u64)> {
            let mut f = File::open(p)?;
            let mut hash = Sha256::new();
            let mut total = 0;
            let mut buffer = [0u8; 65536];
            loop {
                let count = f.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                hash.update(&buffer[..count]);
                total += count as u64;
            }
            Ok((format!("{:x}", hash.finalize()), total))
        };
        let cached: Option<Asset> = fs::read(&receipt)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok());
        let mut asset = if target.exists() {
            let (sha256, bytes) = hash_file(&target)?;
            let known = cached.context("cached asset has no provenance receipt; remove the identified cache file and retry")?;
            ensure!(
                known.url == url && known.sha256 == sha256 && known.bytes == bytes,
                "cached asset integrity mismatch: {name}"
            );
            known
        } else {
            crate::emit(serde_json::json!({"kind":"download", "file":name, "url":url}))?;
            let mut response = self.client.get(url).send()?.error_for_status()?;
            const MAX: u64 = 768 * 1024 * 1024;
            ensure!(
                response.content_length().is_none_or(|len| len <= MAX),
                "asset exceeds download limit: {name}"
            );
            let temporary = target.with_extension("part");
            let mut file = File::create(&temporary)?;
            let mut hash = Sha256::new();
            let mut bytes = 0u64;
            let mut buffer = [0u8; 65536];
            loop {
                let count = response.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                bytes += count as u64;
                ensure!(bytes <= MAX, "asset exceeded download limit");
                file.write_all(&buffer[..count])?;
                hash.update(&buffer[..count]);
            }
            file.sync_all()?;
            let sha256 = format!("{:x}", hash.finalize());
            if let Some(expected) = expected {
                ensure!(sha256 == expected, "upstream asset digest mismatch: {name}");
            }
            fs::rename(temporary, &target)?;
            let value = Asset {
                url: url.into(),
                sha256,
                bytes,
            };
            fs::write(&receipt, serde_json::to_vec_pretty(&value)?)?;
            value
        };
        if let Some(expected) = expected {
            ensure!(
                asset.sha256 == expected,
                "cached digest differs from revision manifest: {name}"
            );
        }
        asset.url = url.into();
        self.manifest.push(asset);
        Ok(target)
    }
    fn model_files(&mut self) -> Result<(PathBuf, PathBuf, PathBuf)> {
        let metadata = self.get(
            "model-info.json",
            &format!(
                "https://huggingface.co/api/models/{MODEL}/revision/{MODEL_REVISION}?blobs=true"
            ),
            None,
        )?;
        let info: Value = serde_json::from_slice(&fs::read(metadata)?)?;
        ensure!(
            info["sha"].as_str() == Some(MODEL_REVISION),
            "model revision changed"
        );
        let digest = info["siblings"]
            .as_array()
            .and_then(|v| v.iter().find(|x| x["rfilename"] == "model.safetensors"))
            .and_then(|x| x["lfs"]["sha256"].as_str())
            .context("model weight digest absent")?;
        let base = format!("https://huggingface.co/{MODEL}/resolve/{MODEL_REVISION}");
        let weights = self.get(
            "model.safetensors",
            &format!("{base}/model.safetensors"),
            Some(digest),
        )?;
        let config = self.get("config.json", &format!("{base}/config.json"), None)?;
        let tokenizer = self.get("tokenizer.json", &format!("{base}/tokenizer.json"), None)?;
        self.get("model-card.md", &format!("{base}/README.md"), None)?;
        Ok((weights, config, tokenizer))
    }
    pub fn prepare(&mut self, verify: bool) -> Result<()> {
        self.model_files()?;
        self.get("commonsense_170k.json", &format!("https://raw.githubusercontent.com/AGI-Edgerunners/LLM-Adapters/{DATA_REVISION}/ft-training_set/commonsense_170k.json"), None)?;
        self.get("DATA_LICENSE", &format!("https://raw.githubusercontent.com/AGI-Edgerunners/LLM-Adapters/{DATA_REVISION}/DATA_LICENSE"), None)?;
        for name in if verify { &TASKS[..1] } else { &TASKS[..] } {
            self.get(&format!("{name}.test.json"), &format!("https://raw.githubusercontent.com/AGI-Edgerunners/LLM-Adapters/{DATA_REVISION}/dataset/{name}/test.json"), None)?;
        }
        Ok(())
    }
    pub fn model(&mut self) -> Result<(Vec<u8>, crate::model::Config, Tokenizer)> {
        let (weights, config, tokenizer) = self.model_files()?;
        let mut tokenizer =
            Tokenizer::from_file(tokenizer).map_err(|e| anyhow::anyhow!("tokenizer: {e}"))?;
        tokenizer
            .with_truncation(None)
            .map_err(|e| anyhow::anyhow!("tokenizer configuration: {e}"))?;
        tokenizer.with_padding(None);
        Ok((
            fs::read(weights)?,
            serde_json::from_slice(&fs::read(config)?)?,
            tokenizer,
        ))
    }
    pub fn dataset(&mut self, relative: &str, name: &str) -> Result<Vec<Row>> {
        let path = self.get(name, &format!("https://raw.githubusercontent.com/AGI-Edgerunners/LLM-Adapters/{DATA_REVISION}/{relative}"), None)?;
        let rows: Vec<Row> = serde_json::from_slice(&fs::read(path)?)?;
        ensure!(!rows.is_empty(), "empty dataset {name}");
        Ok(rows)
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Row {
    pub instruction: String,
    #[serde(default)]
    pub input: String,
    #[serde(default)]
    pub output: String,
    #[serde(default)]
    pub answer: String,
}
impl Row {
    pub fn prompt(&self) -> String {
        if self.input.is_empty() {
            format!(
                "Below is an instruction that describes a task. Write a response that appropriately completes the request.\n\n### Instruction:\n{}\n\n### Response:\n",
                self.instruction
            )
        } else {
            format!(
                "Below is an instruction that describes a task, paired with an input that provides further context. Write a response that appropriately completes the request.\n\n### Instruction:\n{}\n\n### Input:\n{}\n\n### Response:\n",
                self.instruction, self.input
            )
        }
    }
    pub fn target(&self) -> &str {
        if self.output.is_empty() {
            &self.answer
        } else {
            &self.output
        }
    }
    pub fn encode(&self, tokenizer: &Tokenizer, sequence: usize) -> Result<Vec<i32>> {
        ensure!(
            !self.target().is_empty(),
            "training/evaluation row has no response"
        );
        let full = format!("{}{}<|endoftext|>", self.prompt(), self.target());
        let encoding = tokenizer
            .encode(full, false)
            .map_err(|e| anyhow::anyhow!("encode: {e}"))?;
        let ids: Vec<i32> = encoding
            .get_ids()
            .iter()
            .map(|&n| i32::try_from(n).context("token exceeds integer range"))
            .collect::<Result<_>>()?;
        // Keep the response when a prompt exceeds the local context budget; record this policy.
        let start = ids.len().saturating_sub(sequence + 1);
        ensure!(ids.len() - start >= 2, "not enough causal tokens");
        Ok(ids[start..].to_vec())
    }
}
