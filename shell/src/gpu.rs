//! Native driver inspection, never a browser WebGPU request or training job.

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Inspection {
    runtime: &'static str,
    pub hardware_gpu_detected: bool,
    training_verified: bool,
    cpu_training_fallback: bool,
    adapters: Vec<Adapter>,
}

#[derive(Debug, Serialize)]
struct Adapter {
    name: String,
    backend: String,
    device_type: String,
    hardware: bool,
}

pub fn inspect() -> Inspection {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::VULKAN | wgpu::Backends::METAL | wgpu::Backends::DX12;
    let instance = wgpu::Instance::new(descriptor);
    let adapters: Vec<Adapter> =
        pollster::block_on(instance.enumerate_adapters(wgpu::Backends::all()))
            .into_iter()
            .map(|adapter| {
                let info = adapter.get_info();
                Adapter {
                    name: info.name,
                    backend: format!("{:?}", info.backend),
                    device_type: format!("{:?}", info.device_type),
                    hardware: matches!(
                        info.device_type,
                        wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
                    ),
                }
            })
            .collect();
    Inspection {
        runtime: "native-wgpu",
        hardware_gpu_detected: adapters.iter().any(|adapter| adapter.hardware),
        training_verified: false,
        cpu_training_fallback: false,
        adapters,
    }
}
