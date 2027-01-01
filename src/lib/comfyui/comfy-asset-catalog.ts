import type { ComfyImageModel } from '../comfy-models/client';
import type { ComfyAssetKind } from './comfy-asset-kinds';
import { checksSectionPath } from '../app/ui-labels';

export type ComfyCatalogAsset = {
  id: string;
  label: string;
  kind: ComfyAssetKind;
  /** Relative filename under the kind’s models folder (may include subdirs). */
  filename: string;
  /** Hugging Face (or allowlisted) resolve URL — omit for docs-only rows. */
  url?: string;
  sha256?: string;
  bytes?: number;
  /** App model ids that expect this weight. */
  modelIds: Array<ComfyImageModel | string>;
  notes?: string;
  /** Hint that Install needs HF_TOKEN (gated BFL packs, etc.). */
  requiresHfToken?: boolean;
};

/** Hosts allowed for curated downloads (no client-supplied URLs). */
export const COMFY_ASSET_DOWNLOAD_HOSTS = [
  'huggingface.co',
  'hf.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'cdn-lfs-eu-1.huggingface.co',
  'cdn.hf.co',
  'cas-server.xethub.hf.co',
] as const;

export function isAllowlistedAssetUrl(urlString: string): boolean {
  try {
    const url = new URL(urlString);
    if (url.protocol !== 'https:') {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (host === 'civitai.com' || host.endsWith('.civitai.com')) {
      return /^\/api\/download\/models\/\d+\/?$/.test(url.pathname);
    }
    if (
      COMFY_ASSET_DOWNLOAD_HOSTS.some(allowed => host === allowed || host.endsWith(`.${allowed}`))
    ) {
      return true;
    }
    // HF Xet / CloudFront bridges: us.aws.cdn.hf.co, eu-west-*.cdn.hf.co, …
    if (host.endsWith('.hf.co') || host.endsWith('.huggingface.co')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const QWEN_T2I_MODELS = [
  'qwen-image-2512',
  'qwen-image-2512-lightning-4',
  'qwen-image-2512-lightning-8',
  'qwen-image-2.0',
  'qwen-rapid-aio-sfw',
  'qwen-rapid-aio-nsfw',
] as const;

const QWEN_EDIT_MODELS = [
  'qwen-image-2.1-edit',
  'qwen-image-2.1-edit-lightning-4',
  'qwen-image-2.1-edit-pruna-8',
  'qwen-image-2.1-edit-turbo-8',
  'qwen-image-2.1-edit-noct',
  'qwen-image-2.1-edit-noct-fast-8',
  'qwen-image-edit',
  'qwen-image-edit-2511',
  'qwen-image-edit-2511-lightning-4',
  'qwen-image-edit-2511-lightning-8',
  'qwen-image-edit-2509',
  'qwen-rapid-aio-edit',
  'qwen-rapid-aio-edit-nsfw',
] as const;

const QWEN_SHARED_MODELS = [...QWEN_T2I_MODELS, ...QWEN_EDIT_MODELS] as const;

const KLEIN_MODELS = [
  'flux-2-klein',
  'flux-2-klein-4b-distilled',
  'flux-2-klein-9b',
  'flux-2-klein-9b-distilled',
  'flux-2-klein-9b-kv',
] as const;

const WAN_MODELS = ['wan-video', 'wan-video-rapid-aio', 'wan-video-lightning-4'] as const;

export const NATIVE_VIDEO_MODEL_IDS = [
  ...WAN_MODELS,
  'hunyuan-video',
  'hunyuan-video-1.5',
  'ltx-video',
  'ltx-video-2',
] as const;

export const NATIVE_AUDIO_MODEL_IDS = ['stable-audio'] as const;

export const NATIVE_MESH_MODEL_IDS = ['hunyuan-3d'] as const;

const Z_IMAGE_MODELS = ['z-image', 'z-image-turbo'] as const;

const BOOGU_EDIT_MODELS = ['boogu-image-edit', 'boogu-image-edit-turbo'] as const;

const BOOGU_IMAGE_MODELS = ['boogu-image', 'boogu-image-turbo'] as const;

const BOOGU_ALL_MODELS = [...BOOGU_IMAGE_MODELS, ...BOOGU_EDIT_MODELS] as const;

/**
 * Curated weights tied to suggested loader maps / supported workflows.
 * Entries without `url` are docs-only (show expected filename, no Install).
 */
export const COMFY_ASSET_CATALOG: ComfyCatalogAsset[] = [
  // ── SDXL ──────────────────────────────────────────────────────────
  {
    id: 'sdxl-base',
    label: 'SDXL base 1.0',
    kind: 'checkpoint',
    filename: 'sd_xl_base_1.0.safetensors',
    url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0/resolve/main/sd_xl_base_1.0.safetensors',
    bytes: 6938078334,
    modelIds: ['sdxl'],
  },
  {
    id: 'sdxl-refiner',
    label: 'SDXL refiner 1.0',
    kind: 'refiner',
    filename: 'sd_xl_refiner_1.0.safetensors',
    url: 'https://huggingface.co/stabilityai/stable-diffusion-xl-refiner-1.0/resolve/main/sd_xl_refiner_1.0.safetensors',
    modelIds: ['sdxl'],
  },
  {
    id: 'sdxl-vae',
    label: 'SDXL VAE',
    kind: 'vae',
    filename: 'sdxl_vae.safetensors',
    url: 'https://huggingface.co/stabilityai/sdxl-vae/resolve/main/sdxl_vae.safetensors',
    bytes: 334641164,
    modelIds: ['sdxl'],
  },

  // ── Upscale ───────────────────────────────────────────────────────
  {
    id: 'ultrasharp-4x',
    label: '4x UltraSharp (upscale)',
    kind: 'upscale',
    filename: '4x-UltraSharp.pth',
    url: 'https://huggingface.co/Kim2091/UltraSharp/resolve/main/4x-UltraSharp.pth',
    bytes: 66961958,
    sha256: 'a5812231fc936b42af08a5edba784195495d303d5b3248c24489ef0c4021fe01',
    modelIds: ['default', 'sdxl', 'flux-dev', ...KLEIN_MODELS],
  },
  {
    id: 'nmkd-siax-4x',
    label: '4x NMKD Siax (upscale)',
    kind: 'upscale',
    filename: '4x_NMKD-Siax_200k.pth',
    url: 'https://huggingface.co/gemasai/4x_NMKD-Siax_200k/resolve/main/4x_NMKD-Siax_200k.pth',
    bytes: 66957746,
    modelIds: [...QWEN_SHARED_MODELS, 'default'],
    notes: 'Preferred neural upscaler for Qwen / people stacks.',
  },

  // ── Qwen Image (T2I) ──────────────────────────────────────────────
  {
    id: 'qwen-image-2512-bf16',
    label: 'Qwen Image 2512 (bf16 UNET)',
    kind: 'unet',
    filename: 'qwen_image_2512_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_2512_bf16.safetensors',
    bytes: 40861031488,
    modelIds: [...QWEN_T2I_MODELS],
  },
  {
    id: 'qwen-image-2512-fp8',
    label: 'Qwen Image 2512 (fp8 UNET)',
    kind: 'unet',
    filename: 'qwen_image_2512_fp8_e4m3fn.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_2512_fp8_e4m3fn.safetensors',
    bytes: 20430679144,
    modelIds: [...QWEN_T2I_MODELS],
    notes: 'Lower-VRAM alternative to bf16.',
  },
  // ── Qwen-Image 2.1 (Engine → Renderer on Qwen-Edit engines) ────────────
  {
    id: 'qwen-image-2.1-bf16',
    label: 'Qwen-Image 2.1 (bf16 diffusion model)',
    kind: 'unet',
    filename: 'qwen_image_2.1_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_bf16.safetensors',
    bytes: 14230280616,
    // Noct-Q loads its own full model instead.
    modelIds: QWEN_EDIT_MODELS.filter(id => !id.startsWith('qwen-image-2.1-edit-noct')),
  },
  {
    id: 'qwen-image-2.1-text-encoder',
    label: 'Qwen-Image 2.1 text encoder (Qwen3-VL 8B int8)',
    kind: 'clip',
    filename: 'qwen3vl_8b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3vl_8b_int8_convrot.safetensors',
    modelIds: [...QWEN_EDIT_MODELS],
  },
  {
    id: 'qwen-image-2.1-vae',
    label: 'Qwen-Image 2.1 VAE',
    kind: 'vae',
    filename: 'qwen_image_2.1_vae_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors',
    modelIds: [...QWEN_EDIT_MODELS],
  },
  {
    id: 'qwen-image-2.1-pruna-8step',
    label: 'Qwen-Image 2.1 Pruna 8-step LoRA',
    kind: 'lora',
    filename: 'p_qwen_image_2.1_8step_v0.1.safetensors',
    url: 'https://huggingface.co/PrunaAI/Pruna-Qwen-Image-2.1/resolve/main/p_qwen_image_2.1_8step_v0.1.safetensors',
    bytes: 335606104,
    modelIds: ['qwen-image-2.1-edit-pruna-8'],
  },
  {
    id: 'qwen-image-2.1-turbo-int8',
    label: 'Qwen-Image 2.1 Turbo (int8 checkpoint, Qwen Research License)',
    kind: 'unet',
    filename: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors',
    bytes: 7256787829,
    sha256: '8144a0182964aa8403ad6dbc011db837304167d235161b9aabaa8532e967314c',
    modelIds: ['qwen-image-2.1-edit-turbo-8'],
    notes:
      'Turbo on its own — replaces the 2.1 base + Turbo LoRA for the Turbo engine (half the download).',
  },
  {
    id: 'qwen-image-2.1-noct-q-v4',
    label: 'Qwen-Image 2.1 Noct-Q V4 (int8, uncensored, Qwen Research License)',
    kind: 'unet',
    filename: 'NoctQ_V4_int8_convrot.safetensors',
    url: 'https://huggingface.co/Noctaluna/Noct-Q-Uncensored-Qwen-Image-2.1/resolve/main/NoctQ_V4_int8_convrot.safetensors',
    bytes: 7256784368,
    sha256: '4d92d5538253ab36e6a73b056cce5f697950f4303cb9e6686a3198d0ea13f9e8',
    modelIds: ['qwen-image-2.1-edit-noct', 'qwen-image-2.1-edit-noct-fast-8'],
    notes:
      'Noct-Q engine: a full Qwen-Image 2.1 merge (Noctaluna). Uses the 2.1 text encoder and VAE. Adult content; non-commercial use only.',
  },
  {
    id: 'qwen-image-2.1-turbo-lora',
    label: 'Qwen-Image 2.1 Turbo 8-step LoRA (Qwen Research License)',
    kind: 'lora',
    filename: 'qwen_image_2.1_turbo_lora_avg_rank_178_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/loras/qwen_image_2.1_turbo_lora_avg_rank_178_bf16.safetensors',
    bytes: 913314512,
    modelIds: ['qwen-image-2.1-edit-turbo-8'],
    notes: 'Only needed without the Turbo int8 checkpoint (with the 2.1 base).',
  },
  {
    id: 'qwen-image-2.1-nsfw-edit-lora',
    label: 'Qwen-Image 2.1 NSFW Image Edit LoRA (RunningHubAI)',
    kind: 'lora',
    filename: 'Qwen-Image-2.1 NSFW Image Edit.safetensors',
    url: 'https://huggingface.co/RunningHubAI/rh-qwen-image-2.1-aio-nsfw-lora/resolve/main/Qwen-Image-2.1%20NSFW%20Image%20Edit.safetensors',
    bytes: 83943552,
    sha256: '9c143cbfe7b016efdce7499506c02d0bfa1842ae6524bb64e05888f2e325e67a',
    modelIds: [
      'qwen-image-2.1-edit-turbo-8',
      'qwen-image-2.1-edit-pruna-8',
      'qwen-image-2.1-edit-lightning-4',
      'qwen-image-2.1-edit',
    ],
    notes:
      'Optional — automatically applied at strength 0.7 on nude/NSFW Qwen-Image 2.1 renders when installed (skip on Noct-Q). Adult content.',
  },
  {
    id: 'qwen-image-2.1-fun-controlnet-union',
    label: 'Qwen-Image 2.1 Fun ControlNet Union (pose control, Qwen Research License)',
    kind: 'controlnet',
    filename: 'Qwen-Image-2.1-Fun-Controlnet-Union-ComfyUI.safetensors',
    url: 'https://huggingface.co/t8star/Qwen-Image-2.1-Fun-Controlnet-Union-Comfy/resolve/main/Qwen-Image-2.1-Fun-Controlnet-Union-ComfyUI.safetensors',
    bytes: 7550980272,
    sha256: 'b3f0f3a54a4b12e0e0fbd4c5f0d68785360f775ab9186641c4f28a7817e29711',
    modelIds: [
      'qwen-image-2.1-edit-turbo-8',
      'qwen-image-2.1-edit-pruna-8',
      'qwen-image-2.1-edit-lightning-4',
      'qwen-image-2.1-edit',
      'qwen-image-2.1-edit-noct',
      'qwen-image-2.1-edit-noct-fast-8',
    ],
    notes:
      'Optional — Settings → Prompt quality → Stronger pose control (slower). Needs the T8 Comfyui-Qwen-Image-2.1-Fun-Controlnet-Union-T8 nodes. Non-commercial use only.',
  },
  {
    id: 'qwen-image-vae',
    label: 'Qwen Image VAE',
    kind: 'vae',
    filename: 'qwen_image_vae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors',
    bytes: 253806246,
    sha256: 'a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f',
    modelIds: [...QWEN_SHARED_MODELS],
  },
  {
    id: 'qwen-2.5-vl-7b-fp8',
    label: 'Qwen 2.5-VL 7B text encoder (fp8)',
    kind: 'clip',
    filename: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors',
    bytes: 9384670680,
    modelIds: [...QWEN_SHARED_MODELS],
    notes: 'Recommended CLIP for most Qwen installs (models/text_encoders).',
  },
  {
    id: 'qwen-2.5-vl-7b-bf16',
    label: 'Qwen 2.5-VL 7B text encoder (bf16)',
    kind: 'clip',
    filename: 'qwen_2.5_vl_7b.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b.safetensors',
    bytes: 16584415576,
    modelIds: [...QWEN_SHARED_MODELS],
    notes: 'Full-precision text encoder — large; prefer fp8 unless you need max fidelity.',
  },
  {
    id: 'qwen-lightning-4',
    label: 'Qwen Image Lightning 4-step LoRA',
    kind: 'lora',
    filename: 'Qwen-Image-Lightning-4steps-V2.0.safetensors',
    url: 'https://huggingface.co/lightx2v/Qwen-Image-Lightning/resolve/main/Qwen-Image-Lightning-4steps-V2.0.safetensors',
    bytes: 1698951104,
    modelIds: ['qwen-image-2512-lightning-4'],
  },
  {
    id: 'qwen-lightning-8',
    label: 'Qwen Image Lightning 8-step LoRA',
    kind: 'lora',
    filename: 'Qwen-Image-Lightning-8steps-V2.0.safetensors',
    url: 'https://huggingface.co/lightx2v/Qwen-Image-Lightning/resolve/main/Qwen-Image-Lightning-8steps-V2.0.safetensors',
    bytes: 1698951104,
    modelIds: ['qwen-image-2512-lightning-8'],
  },

  // ── Z-Image (Base + Turbo) ────────────────────────────────────────
  {
    id: 'z-image-base-bf16',
    label: 'Z-Image Base (bf16 UNET)',
    kind: 'unet',
    filename: 'z_image_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/z_image/resolve/main/split_files/diffusion_models/z_image_bf16.safetensors',
    bytes: 12300000000,
    modelIds: ['z-image'],
    notes: 'Comfy-Org Z-Image Base — ~30–50 steps, cfg 3–5.',
  },
  {
    id: 'z-image-turbo-bf16',
    label: 'Z-Image Turbo (bf16 UNET)',
    kind: 'unet',
    filename: 'z_image_turbo_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_bf16.safetensors',
    bytes: 12300000000,
    modelIds: ['z-image-turbo'],
    notes: 'Distilled turbo stack — 6–8 steps, cfg 1.',
  },
  {
    id: 'z-image-qwen3-4b-clip',
    label: 'Z-Image Qwen 3 4B text encoder',
    kind: 'clip',
    filename: 'qwen_3_4b.safetensors',
    url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors',
    bytes: 8044982048,
    modelIds: [...Z_IMAGE_MODELS],
    notes: 'CLIPLoader type lumina2 — shared by Z-Image Base and Turbo.',
  },
  {
    id: 'z-image-ae-vae',
    label: 'Z-Image / FLUX AE VAE',
    kind: 'vae',
    filename: 'ae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors',
    bytes: 335304388,
    modelIds: [...Z_IMAGE_MODELS],
    notes: 'Same Flux.1 AE VAE used by Z-Image workflows (models/vae).',
  },

  // ── Boogu Image (T2I) ─────────────────────────────────────────────
  {
    id: 'boogu-base-bf16',
    label: 'Boogu Image Base (bf16 UNET)',
    kind: 'unet',
    filename: 'boogu_image_base_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_base_bf16.safetensors',
    bytes: 20600000000,
    modelIds: ['boogu-image'],
    notes: 'Full bf16 T2I base — ~25–50 steps, cfg ~4.',
  },
  {
    id: 'boogu-base-fp8',
    label: 'Boogu Image Base (fp8 UNET)',
    kind: 'unet',
    filename: 'boogu_image_base_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_base_fp8_scaled.safetensors',
    bytes: 10300000000,
    modelIds: ['boogu-image'],
    notes: 'VRAM-friendly fp8 base weights.',
  },
  {
    id: 'boogu-turbo-bf16',
    label: 'Boogu Image Turbo (bf16 UNET)',
    kind: 'unet',
    filename: 'boogu_image_turbo_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_turbo_bf16.safetensors',
    bytes: 20600000000,
    modelIds: ['boogu-image-turbo'],
    notes: 'Distilled T2I turbo UNET — 4 steps, cfg 1; no LoRA required.',
  },
  {
    id: 'boogu-turbo-fp8',
    label: 'Boogu Image Turbo (fp8 UNET)',
    kind: 'unet',
    filename: 'boogu_image_turbo_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_turbo_fp8_scaled.safetensors',
    bytes: 10300000000,
    modelIds: ['boogu-image-turbo'],
    notes: 'VRAM-friendly fp8 turbo UNET.',
  },
  {
    id: 'boogu-turbo-lora',
    label: 'Boogu Image Turbo LoRA (rank 128)',
    kind: 'lora',
    filename: 'boogu_image_turbo_lora_rank_128_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/loras/boogu_image_turbo_lora_rank_128_bf16.safetensors',
    bytes: 268435456,
    modelIds: ['boogu-image-turbo'],
    notes:
      'Optional — distilled delta between Boogu base and turbo; use on base/edit to approximate turbo speeds, not required for native Boogu Turbo UNET.',
  },

  // ── Boogu Image Edit ──────────────────────────────────────────────
  {
    id: 'boogu-edit-bf16',
    label: 'Boogu Image Edit (bf16 UNET)',
    kind: 'unet',
    filename: 'boogu_image_edit_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_edit_bf16.safetensors',
    bytes: 20600000000,
    modelIds: ['boogu-image-edit'],
    notes: 'Full bf16 edit weights — ~25–50 steps, cfg ~5.',
  },
  {
    id: 'boogu-edit-fp8',
    label: 'Boogu Image Edit (fp8 UNET)',
    kind: 'unet',
    filename: 'boogu_image_edit_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_edit_fp8_scaled.safetensors',
    bytes: 10300000000,
    modelIds: ['boogu-image-edit'],
    notes: 'VRAM-friendly fp8 — official Comfy docs default.',
  },
  {
    id: 'boogu-edit-turbo-bf16',
    label: 'Boogu Image Edit Turbo (bf16 UNET)',
    kind: 'unet',
    filename: 'boogu_image_edit_turbo_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/diffusion_models/boogu_image_edit_turbo_bf16.safetensors',
    bytes: 20600000000,
    modelIds: ['boogu-image-edit-turbo'],
    notes: 'Distilled edit turbo — 4 steps, cfg 1.',
  },
  {
    id: 'boogu-qwen3vl-clip',
    label: 'Boogu Qwen3-VL 8B text encoder',
    kind: 'clip',
    filename: 'qwen3vl_8b_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/text_encoders/qwen3vl_8b_fp8_scaled.safetensors',
    bytes: 9000000000,
    modelIds: [...BOOGU_ALL_MODELS],
    notes: 'CLIPLoader type boogu — shared by Boogu T2I and Edit stacks.',
  },
  {
    id: 'boogu-flux-vae',
    label: 'Boogu Flux VAE (bf16)',
    kind: 'vae',
    filename: 'flux1_vae_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Boogu-Image/resolve/main/vae/flux1_vae_bf16.safetensors',
    bytes: 335304388,
    modelIds: [...BOOGU_ALL_MODELS],
    notes: 'Comfy-Org repack (preferred). ae.safetensors from Z-Image/FLUX also works.',
  },

  // ── Qwen Image Edit ───────────────────────────────────────────────
  {
    id: 'qwen-image-edit-2511-bf16',
    label: 'Qwen Image Edit 2511 (bf16 UNET)',
    kind: 'unet',
    filename: 'qwen_image_edit_2511_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2511_bf16.safetensors',
    bytes: 40861031560,
    modelIds: [
      'qwen-image-edit-2511',
      'qwen-image-edit-2511-lightning-4',
      'qwen-image-edit-2511-lightning-8',
      'qwen-rapid-aio-edit',
    ],
  },
  {
    // What Lightning and the face finish render on when installed (preferInstalledFp8ForEdit2511,
    // resolveFaceFinisher): half the size, fits a 24 GB card with its text encoder.
    id: 'qwen-image-edit-2511-fp8mixed',
    label: 'Qwen Image Edit 2511 (fp8mixed UNET)',
    kind: 'unet',
    filename: 'qwen_image_edit_2511_fp8mixed.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2511_fp8mixed.safetensors',
    bytes: 20533762817,
    modelIds: ['qwen-image-edit-2511-lightning-4', 'qwen-image-edit-2511-lightning-8'],
  },
  {
    id: 'qwen-image-edit-2509-bf16',
    label: 'Qwen Image Edit 2509 (bf16 UNET)',
    kind: 'unet',
    filename: 'qwen_image_edit_2509_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2509_bf16.safetensors',
    bytes: 40861031488,
    modelIds: ['qwen-image-edit-2509'],
  },
  {
    id: 'qwen-edit-lightning-4',
    label: 'Qwen Edit 2511 Lightning 4-step LoRA',
    kind: 'lora',
    filename: 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors',
    url: 'https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors',
    bytes: 849608296,
    modelIds: ['qwen-image-edit-2511-lightning-4'],
  },
  {
    id: 'qwen-edit-lightning-8',
    label: 'Qwen Edit 2511 Lightning 8-step LoRA',
    kind: 'lora',
    filename: 'Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors',
    url: 'https://huggingface.co/lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors',
    bytes: 849608296,
    modelIds: ['qwen-image-edit-2511-lightning-8'],
  },

  // ── Qwen Rapid AIO (Phr00t checkpoint merges) ─────────────────────
  {
    id: 'qwen-rapid-aio-sfw-checkpoint',
    label: 'Qwen Rapid AIO SFW / Edit (v23)',
    kind: 'checkpoint',
    filename: 'Qwen-Rapid-AIO-SFW-v23.safetensors',
    url: 'https://huggingface.co/Phr00t/Qwen-Image-Edit-Rapid-AIO/resolve/main/v23/Qwen-Rapid-AIO-SFW-v23.safetensors',
    bytes: 28400000000,
    modelIds: ['qwen-rapid-aio-sfw', 'qwen-rapid-aio-edit'],
    notes:
      'Phr00t SFW dual-purpose merge — Short/Story Edit + Generate T2I. Map to v21 in Settings if that weight is preferred.',
  },
  {
    id: 'qwen-rapid-aio-nsfw-checkpoint',
    label: 'Qwen Rapid AIO NSFW / Edit NSFW (v23)',
    kind: 'checkpoint',
    filename: 'Qwen-Rapid-AIO-NSFW-v23.safetensors',
    url: 'https://huggingface.co/Phr00t/Qwen-Image-Edit-Rapid-AIO/resolve/main/v23/Qwen-Rapid-AIO-NSFW-v23.safetensors',
    bytes: 28400000000,
    modelIds: ['qwen-rapid-aio-nsfw', 'qwen-rapid-aio-edit-nsfw'],
    notes:
      'Phr00t NSFW dual-purpose merge — Short/Story intimate Edit and adult text-to-image. Map to v21 in Settings if that weight is preferred.',
  },

  // ── FLUX.1 ────────────────────────────────────────────────────────
  {
    id: 'flux1-dev-unet',
    label: 'FLUX.1-dev UNET (fp8)',
    kind: 'unet',
    filename: 'flux1-dev-fp8.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux1-dev/resolve/main/flux1-dev-fp8.safetensors',
    bytes: 17246524772,
    modelIds: ['flux-dev'],
    notes: 'Public Comfy-Org fp8 pack. Full bf16 flux1-dev.safetensors is also on this repo.',
  },
  {
    id: 'flux1-dev-unet-bf16',
    label: 'FLUX.1-dev UNET (bf16)',
    kind: 'unet',
    filename: 'flux1-dev.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux1-dev/resolve/main/flux1-dev.safetensors',
    bytes: 23802932552,
    modelIds: ['flux-dev'],
  },
  {
    id: 'flux1-ae',
    label: 'FLUX.1 AE VAE',
    kind: 'vae',
    filename: 'ae.safetensors',
    modelIds: ['flux-ultrareal-v4'],
    notes:
      'Used only by UltraReal Fine-Tune v4. Gated on black-forest-labs/FLUX.1-dev — place manually or download with HF_TOKEN after accepting the license.',
    requiresHfToken: true,
  },
  {
    id: 'flux-clip-l',
    label: 'FLUX CLIP-L text encoder',
    kind: 'clip',
    filename: 'clip_l.safetensors',
    url: 'https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/clip_l.safetensors',
    bytes: 246144152,
    modelIds: ['flux-dev', 'hunyuan-video'],
    notes: 'Also DualCLIP clip_l for Hunyuan Video.',
  },
  {
    id: 'flux-t5xxl-fp8',
    label: 'FLUX T5-XXL text encoder (fp8 scaled)',
    kind: 'clip',
    filename: 't5xxl_fp8_e4m3fn_scaled.safetensors',
    url: 'https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp8_e4m3fn_scaled.safetensors',
    bytes: 5157348688,
    modelIds: ['flux-dev'],
    notes: 'DualCLIPLoader clip_name2 for FLUX.1-dev.',
  },

  // ── Bria Fibo 2.0 Edit Turbo (still engine, ComfyUI-Fibo2 nodes) ──────
  {
    id: 'fibo2-edit-turbo-nodepack',
    label: 'Fibo 2.0 Edit Turbo (bf16, converted for ComfyUI-Fibo2, CC BY-NC 4.0)',
    kind: 'unet',
    // Saved under its own name: Comfy-Org's repackage (for ComfyUI's built-in Fibo support) has
    // the same upstream name and another layout, which the node pack refuses.
    filename: 'fibo2_edit_turbo_nodepack_bf16.safetensors',
    url: 'https://huggingface.co/theunlikely/Fibo-2.0-edit-turbo-ComfyUI/resolve/main/diffusion_models/fibo2_edit_turbo_bf16.safetensors',
    bytes: 16254771202,
    sha256: '7a539f0d27e872d485ff7cf82ea0641441f0b306aed64282800d02535285dbea',
    modelIds: ['fibo-2-edit-turbo'],
    notes:
      'Fibo 2.0 engine. Needs the ComfyUI-Fibo2 custom nodes (https://github.com/drphero/ComfyUI-Fibo2). Uses the FLUX.2 VAE and the Qwen3-VL 4B text encoder. Non-commercial use only (Bria).',
  },
  {
    id: 'fibo2-qwen3vl-4b-int8',
    label: 'Fibo 2.0 text encoder (Qwen3-VL 4B int8)',
    kind: 'clip',
    filename: 'qwen3vl_4b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Fibo-2.0/resolve/main/text_encoders/qwen3vl_4b_int8_convrot.safetensors',
    bytes: 4858559240,
    sha256: '32de113cbf8282b02cbff0794b637b9d6676da09314a1db5a30bcea9bf4ee01c',
    modelIds: ['fibo-2-edit-turbo'],
  },

  // ── FLUX.2 / Klein ────────────────────────────────────────────────
  {
    id: 'flux2-vae',
    label: 'FLUX.2 VAE',
    kind: 'vae',
    filename: 'flux2-vae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux2-dev/resolve/main/split_files/vae/flux2-vae.safetensors',
    bytes: 336213556,
    modelIds: [...KLEIN_MODELS, 'fibo-2-edit-turbo'],
  },
  {
    id: 'flux2-klein-4b',
    label: 'FLUX.2 Klein 4B distilled UNET',
    kind: 'unet',
    filename: 'flux-2-klein-4b.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux2-klein/resolve/main/split_files/diffusion_models/flux-2-klein-4b.safetensors',
    bytes: 7751105712,
    modelIds: ['flux-2-klein-4b-distilled', 'flux-2-klein'],
  },
  {
    id: 'flux2-klein-base-4b',
    label: 'FLUX.2 Klein 4B Base UNET',
    kind: 'unet',
    filename: 'flux-2-klein-base-4b.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux2-klein/resolve/main/split_files/diffusion_models/flux-2-klein-base-4b.safetensors',
    bytes: 7751105712,
    modelIds: ['flux-2-klein'],
  },
  {
    id: 'flux2-klein-qwen3-4b',
    label: 'Klein Qwen3-4B text encoder',
    kind: 'clip',
    filename: 'qwen_3_4b.safetensors',
    url: 'https://huggingface.co/Comfy-Org/flux2-klein/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors',
    bytes: 8044982048,
    modelIds: ['flux-2-klein', 'flux-2-klein-4b-distilled'],
  },
  {
    id: 'flux2-klein-9b',
    label: 'FLUX.2 Klein 9B UNET',
    kind: 'unet',
    filename: 'flux-2-klein-9b.safetensors',
    modelIds: ['flux-2-klein-9b', 'flux-2-klein-9b-distilled'],
    notes: 'Often gated / third-party — place under diffusion_models when you have a pack.',
    requiresHfToken: true,
  },
  {
    id: 'flux2-klein-9b-kv',
    label: 'FLUX.2 Klein 9B KV UNET',
    kind: 'unet',
    filename: 'flux-2-klein-9b-kv.safetensors',
    url: 'https://huggingface.co/black-forest-labs/FLUX.2-klein-9b-kv/resolve/main/flux-2-klein-9b-kv.safetensors',
    bytes: 18157185168,
    modelIds: ['flux-2-klein-9b-kv'],
    notes: 'KV-cache variant — best multi-ref edit latency. Place under diffusion_models/.',
    requiresHfToken: true,
  },
  {
    id: 'flux2-klein-qwen3-8b',
    label: 'Klein Qwen3-8B text encoder (fp8mixed)',
    kind: 'clip',
    filename: 'qwen_3_8b_fp8mixed.safetensors',
    modelIds: ['flux-2-klein-9b', 'flux-2-klein-9b-distilled', 'flux-2-klein-9b-kv'],
    notes: 'Expected DualCLIP for Klein 9B — place under text_encoders.',
  },

  // ── WAN video ─────────────────────────────────────────────────────
  {
    id: 'wan-video-rapid-aio',
    label: 'WAN 2.2 I2V Rapid AIO SFW (Phr00t v10)',
    kind: 'checkpoint',
    filename: 'wan2.2-i2v-rapid-aio-v10.safetensors',
    url: 'https://huggingface.co/Phr00t/WAN2.2-14B-Rapid-AllInOne/resolve/main/v10/wan2.2-i2v-rapid-aio-v10.safetensors',
    bytes: 23387046451,
    modelIds: [...WAN_MODELS],
    notes:
      'Preferred video checkpoint — model + CLIP + VAE in one file. CFG 1, 4–10 steps. Put this in checkpoints/, not diffusion_models/.',
  },
  {
    id: 'wan-video-rapid-aio-nsfw',
    label: 'WAN 2.2 I2V Rapid AIO NSFW (Phr00t v10)',
    kind: 'checkpoint',
    filename: 'wan2.2-i2v-rapid-aio-v10-nsfw.safetensors',
    url: 'https://huggingface.co/Phr00t/WAN2.2-14B-Rapid-AllInOne/resolve/main/v10/wan2.2-i2v-rapid-aio-v10-nsfw.safetensors',
    bytes: 23387046339,
    modelIds: [...WAN_MODELS],
    notes: 'NSFW twin of Rapid AIO v10. Same Install folder (checkpoints/).',
  },
  {
    id: 'wan-video-lightning-low-noise',
    label: 'WAN 2.2 Lightning 4-step T2V low-noise LoRA',
    kind: 'lora',
    filename: 'Wan2.2-Lightning-low_noise_model.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_low_noise.safetensors',
    bytes: 1226977424,
    modelIds: ['wan-video-lightning-4', 'wan-video', 'clip-realism', 'clip-vace'],
    notes:
      'Comfy-Org LightX2V 4-step low-noise LoRA, saved as the filename WAN Lightning scaffolds look up.',
  },
  {
    id: 'wan-video-lightning-high-noise',
    label: 'WAN 2.2 Lightning 4-step T2V high-noise LoRA',
    kind: 'lora',
    filename: 'Wan2.2-Lightning-high_noise_model.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors',
    bytes: 1226977424,
    modelIds: ['wan-video-lightning-4', 'wan-video', 'clip-vace'],
    notes: 'Pair with the low-noise 4-step LoRA on dual-noise WAN Lightning graphs.',
  },
  {
    id: 'wan-video-lightning-i2v-low-noise',
    label: 'WAN 2.2 Lightning 4-step I2V low-noise LoRA',
    kind: 'lora',
    filename: 'wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors',
    bytes: 1226977424,
    modelIds: ['wan-video-lightning-4', 'wan-video'],
    notes:
      'Use when Lightning clips start from a still (I2V). Map as {{LORA_LIGHTNING}} if needed.',
  },
  {
    id: 'wan-video-lightning-i2v-high-noise',
    label: 'WAN 2.2 Lightning 4-step I2V high-noise LoRA',
    kind: 'lora',
    filename: 'wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors',
    bytes: 1226977424,
    modelIds: ['wan-video-lightning-4', 'wan-video'],
    notes: 'Pair with the I2V low-noise 4-step LoRA when the init frame is set.',
  },
  {
    id: 'wan-video-14b',
    label: 'WAN 2.2 T2V 14B high-noise',
    kind: 'unet',
    filename: 'wan2.2_t2v_high_noise_14B_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_repackaged/resolve/main/split_files/diffusion_models/wan2.2_t2v_high_noise_14B_fp16.safetensors',
    bytes: 28577095592,
    modelIds: ['wan-video'],
    notes: 'Official split T2V stack — skip if you are using Rapid AIO.',
  },
  {
    id: 'wan-video-14b-low',
    label: 'WAN 2.2 T2V 14B low-noise',
    kind: 'unet',
    filename: 'wan2.2_t2v_low_noise_14B_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_repackaged/resolve/main/split_files/diffusion_models/wan2.2_t2v_low_noise_14B_fp16.safetensors',
    bytes: 28577095592,
    modelIds: ['wan-video'],
    notes: 'Pair with high-noise for dual-noise WAN T2V scaffolds.',
  },
  {
    id: 'wan-video-i2v-14b',
    label: 'WAN 2.2 I2V 14B high-noise',
    kind: 'unet',
    filename: 'wan2.2_i2v_high_noise_14B_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_high_noise_14B_fp16.safetensors',
    bytes: 28577914792,
    modelIds: ['wan-video'],
    notes: 'Official split I2V stack — skip if you are using Rapid AIO.',
  },
  {
    id: 'wan-video-i2v-14b-low',
    label: 'WAN 2.2 I2V 14B low-noise',
    kind: 'unet',
    filename: 'wan2.2_i2v_low_noise_14B_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_low_noise_14B_fp16.safetensors',
    bytes: 28577914792,
    modelIds: ['wan-video'],
    notes: 'Pair with I2V high-noise for official dual-noise clip generation.',
  },
  {
    id: 'wan-video-vae',
    label: 'WAN 2.2 VAE',
    kind: 'vae',
    filename: 'wan2.2_vae.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_repackaged/resolve/main/split_files/vae/wan2.2_vae.safetensors',
    bytes: 1409400960,
    modelIds: ['wan-video'],
    notes: 'Required for official WAN split graphs. Rapid AIO already includes a VAE.',
  },
  {
    id: 'wan-umt5-fp8',
    label: 'WAN UMT5-XXL text encoder (fp8)',
    kind: 'clip',
    filename: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    bytes: 6735906897,
    modelIds: ['wan-video', 'copy-moves', 'lip-sync', 'music-dance', 'clip-realism', 'cut-phantom'],
    notes:
      'Required for official WAN split graphs, Copy moves and Lip-sync. Rapid AIO already includes CLIP.',
  },

  // ── Hunyuan Video ─────────────────────────────────────────────────
  {
    id: 'hunyuan-video',
    label: 'Hunyuan Video T2V 720p',
    kind: 'unet',
    filename: 'hunyuan_video_t2v_720p_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_repackaged/resolve/main/split_files/diffusion_models/hunyuan_video_t2v_720p_bf16.safetensors',
    bytes: 25642131432,
    modelIds: ['hunyuan-video'],
  },
  {
    id: 'hunyuan-video-i2v',
    label: 'Hunyuan Video I2V 720p',
    kind: 'unet',
    filename: 'hunyuan_video_image_to_video_720p_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_repackaged/resolve/main/split_files/diffusion_models/hunyuan_video_image_to_video_720p_bf16.safetensors',
    bytes: 25622078672,
    modelIds: ['hunyuan-video'],
    notes: 'Use for still → clip. T2V UNET stays the text-only path.',
  },
  {
    id: 'hunyuan-video-vae',
    label: 'Hunyuan Video VAE',
    kind: 'vae',
    filename: 'hunyuan_video_vae_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_repackaged/resolve/main/split_files/vae/hunyuan_video_vae_bf16.safetensors',
    bytes: 492984198,
    modelIds: ['hunyuan-video'],
  },
  {
    id: 'hunyuan-video-llava',
    label: 'Hunyuan Video LLaVA-Llama3 (fp8)',
    kind: 'clip',
    filename: 'llava_llama3_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_repackaged/resolve/main/split_files/text_encoders/llava_llama3_fp8_scaled.safetensors',
    bytes: 9091392483,
    modelIds: ['hunyuan-video'],
    notes: 'DualCLIP clip_name2 — pair with clip_l.safetensors.',
  },

  // ── Hunyuan Video 1.5 ─────────────────────────────────────────────
  {
    id: 'hunyuan-video-1.5-t2v-720p',
    label: 'Hunyuan Video 1.5 T2V 720p',
    kind: 'unet',
    filename: 'hunyuanvideo1.5_720p_t2v_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_720p_t2v_fp16.safetensors',
    bytes: 16653368128,
    modelIds: ['hunyuan-video-1.5'],
  },
  {
    id: 'hunyuan-video-1.5-i2v-720p',
    label: 'Hunyuan Video 1.5 I2V 720p',
    kind: 'unet',
    filename: 'hunyuanvideo1.5_720p_i2v_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/diffusion_models/hunyuanvideo1.5_720p_i2v_fp16.safetensors',
    bytes: 16653368128,
    modelIds: ['hunyuan-video-1.5'],
    notes: 'Still → clip path for HunyuanVideo 1.5.',
  },
  {
    id: 'hunyuan-video-1.5-vae',
    label: 'Hunyuan Video 1.5 VAE',
    kind: 'vae',
    filename: 'hunyuanvideo15_vae_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/vae/hunyuanvideo15_vae_fp16.safetensors',
    bytes: 2521292758,
    modelIds: ['hunyuan-video-1.5'],
  },
  {
    id: 'hunyuan-video-1.5-qwen',
    label: 'Hunyuan Video 1.5 Qwen 2.5-VL 7B (fp8)',
    kind: 'clip',
    filename: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors',
    bytes: 9384670680,
    modelIds: ['hunyuan-video-1.5'],
    notes: 'Text encoder for HunyuanVideo 1.5 — place under text_encoders/.',
  },

  // ── LTX Video ─────────────────────────────────────────────────────
  {
    id: 'ltx-2.5-distilled-transformer-int8',
    label: 'LTX-2.5 distilled (int8) — talking clips, fast clips',
    kind: 'unet',
    filename: 'ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors',
    bytes: 21504034224,
    requiresHfToken: true,
    modelIds: ['ltx-video-2.5'],
    notes:
      'The LTX-2.5 clip engine: talking clips (a line), conversations, Add voice, and LTX-2.5 (fast) clips. Lightricks.',
  },
  {
    id: 'ltx-2.5-gemma4-text-encoder-int8',
    label: 'LTX-2.5 text encoder (Gemma 4 12B, int8)',
    kind: 'clip',
    filename: 'gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors',
    bytes: 15372969374,
    requiresHfToken: true,
    modelIds: ['ltx-video-2.5'],
    notes: 'Text encoder for LTX-2.5.',
  },
  {
    id: 'ltx-2.5-video-vae',
    label: 'LTX-2.5 video VAE',
    kind: 'vae',
    filename: 'ltx-2.5-video-vae-bf16.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ltx-2.5-video-vae-bf16.safetensors',
    bytes: 1472223346,
    requiresHfToken: true,
    modelIds: ['ltx-video-2.5'],
    notes: 'Video VAE for LTX-2.5.',
  },
  {
    id: 'ltx-2.5-audio-vae',
    label: 'LTX-2.5 audio VAE (talking clips)',
    kind: 'vae',
    filename: 'ltx-2.5-audio-vae-bf16.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ltx-2.5-audio-vae-bf16.safetensors',
    bytes: 364866540,
    requiresHfToken: true,
    modelIds: ['ltx-video-2.5'],
    notes: 'Audio VAE for LTX-2.5 — the sound of talking clips.',
  },
  {
    id: 'ltx-2.5-spatial-upscaler',
    label: 'LTX-2.5 latent upscaler (x2)',
    kind: 'latentupscale',
    filename: 'ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.5/resolve/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors',
    bytes: 995778752,
    requiresHfToken: true,
    modelIds: ['ltx-video-2.5'],
    notes: 'Second-pass upscaler for LTX-2.5 clips.',
  },
  // ── MiniMax-H3 (Day clips: best motion, with sound) ──────────────
  {
    id: 'minimax-h3-fl2va-int8',
    label: 'MiniMax-H3 first/last-frame video+audio (pruned int8)',
    kind: 'unet',
    filename: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    bytes: 20970379616,
    modelIds: ['minimax-h3'],
    notes:
      'The MiniMax-H3 clip engine (Short → Short clips on → MiniMax-H3): the best motion of the three, with sound, about 2½ min a clip. MiniMax-H3 licence: not for use in the US, EU, UK or South Korea.',
  },
  {
    id: 'minimax-h3-turbo-8step-lora',
    label: 'MiniMax-H3 Turbo LoRA (8-step, lightx2v)',
    kind: 'lora',
    filename: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    url: 'https://huggingface.co/lightx2v/Minimax-h3-Turbo/resolve/main/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
    bytes: 1956193000,
    modelIds: ['minimax-h3'],
    notes: 'Makes MiniMax-H3 clips in 6 steps (Apache-2.0).',
  },
  {
    id: 'minimax-h3-text-encoder-nvfp4',
    label: 'MiniMax-H3 text encoder (Qwen3-VL 32B, nvfp4)',
    kind: 'clip',
    filename: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    bytes: 15687142551,
    modelIds: ['minimax-h3'],
    notes:
      'Text encoder for MiniMax-H3. The int8 one spilled into RAM and swap on a 24 GB card — use this one.',
  },
  {
    id: 'minimax-h3-video-vae',
    label: 'MiniMax-H3 video VAE',
    kind: 'vae',
    filename: 'minimax_h3_video_vae_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_fp16.safetensors',
    bytes: 5207808496,
    modelIds: ['minimax-h3'],
    notes: 'Video VAE for MiniMax-H3.',
  },
  {
    id: 'minimax-h3-audio-vae',
    label: 'MiniMax-H3 audio VAE',
    kind: 'vae',
    filename: 'minimax_h3_audio_vae_fp32.safetensors',
    url: 'https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors',
    bytes: 605254808,
    modelIds: ['minimax-h3'],
    notes: 'Audio VAE for MiniMax-H3 — the sound of its clips.',
  },
  // ── Finishing tools (Day ⋯ menu): Sharpen & smooth, Copy moves, Lip-sync, Relight ──
  {
    id: 'wan-video-14b-low-fp8',
    label: 'WAN 2.2 T2V 14B low-noise (fp8)',
    kind: 'unet',
    filename: 'wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors',
    bytes: 14293923632,
    modelIds: ['clip-realism'],
    notes:
      'Make more realistic: a low-strength re-render of a finished clip. Also needs the WAN 2.2 Lightning 4-step T2V low-noise LoRA, the UMT5 text encoder and the WAN 2.1 VAE.',
  },
  {
    id: 'wan-vace-14b-high-fp8',
    label: 'WAN 2.2 Fun VACE 14B high-noise (fp8)',
    kind: 'unet',
    filename: 'wan2.2_fun_vace_high_noise_14B_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-2.2/resolve/main/split_files/diffusion_models/wan2.2_fun_vace_high_noise_14B_fp8_scaled.safetensors',
    bytes: 17346056104,
    modelIds: ['clip-vace'],
    notes:
      'Restyle and Remove from clip (clip/vace.ts), with the low-noise VACE model, both WAN 2.2 Lightning 4-step LoRAs, the UMT5 text encoder and the WAN 2.1 VAE.',
  },
  {
    id: 'wan-vace-14b-low-fp8',
    label: 'WAN 2.2 Fun VACE 14B low-noise (fp8)',
    kind: 'unet',
    filename: 'wan2.2_fun_vace_low_noise_14B_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-2.2/resolve/main/split_files/diffusion_models/wan2.2_fun_vace_low_noise_14B_fp8_scaled.safetensors',
    bytes: 17346056104,
    modelIds: ['clip-vace'],
    notes: 'The second expert for Restyle and Remove from clip (see the high-noise model).',
  },
  {
    id: 'sam3-1-multiplex',
    label: 'SAM 3.1 (video tracking)',
    kind: 'checkpoint',
    filename: 'sam3.1_multiplex_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/sam3.1/resolve/main/checkpoints/sam3.1_multiplex_fp16.safetensors',
    bytes: 1745546848,
    modelIds: ['clip-vace'],
    notes:
      'Remove or replace: follows what was painted on the first frame through the clip. Without it the painted area is the same on every frame.',
  },
  {
    id: 'wan-move-14b-fp8',
    label: 'WAN-Move 14B (fp8, WAN 2.1 I2V with trajectories)',
    kind: 'unet',
    filename: 'Wan21-WanMove_fp8_scaled_e4m3fn_KJ.safetensors',
    url: 'https://huggingface.co/Kijai/WanVideo_comfy_fp8_scaled/resolve/main/WanMove/Wan21-WanMove_fp8_scaled_e4m3fn_KJ.safetensors',
    bytes: 16402832658,
    modelIds: ['motion-brush'],
    notes:
      'Motion brush: a still moved along drawn paths. Also needs the LightX2V I2V 480p step-distill LoRA, CLIP vision H, the UMT5 text encoder and the WAN 2.1 VAE.',
  },
  {
    id: 'seedvr2-3b-int8',
    label: 'SeedVR2 3B video restore / upscale (int8)',
    kind: 'unet',
    filename: 'seedvr2_3b_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/diffusion_models/seedvr2_3b_int8_convrot.safetensors',
    bytes: 3458259704,
    modelIds: ['clip-finish'],
    notes: 'Sharpen & smooth: one-step upscale of a finished clip to 1280 on the long side.',
  },
  {
    id: 'seedvr2-vae',
    label: 'SeedVR2 VAE',
    kind: 'vae',
    filename: 'seedvr2_ema_vae_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/vae/seedvr2_ema_vae_fp16.safetensors',
    bytes: 501324814,
    modelIds: ['clip-finish'],
    notes: 'VAE for SeedVR2.',
  },
  {
    id: 'rife-4.26',
    label: 'RIFE 4.26 frame interpolation',
    kind: 'interpolation',
    filename: 'rife_v4.26.safetensors',
    url: 'https://huggingface.co/Comfy-Org/frame_interpolation/resolve/main/frame_interpolation/rife_v4.26.safetensors',
    bytes: 22674688,
    modelIds: ['clip-finish'],
    notes: 'Sharpen & smooth: twice the frames for a 16 fps clip.',
  },
  {
    id: 'wan-animate-2-distill-int8',
    label: 'Wan Animate 2 distilled (int8)',
    kind: 'unet',
    filename: 'wan_animate_2_distill_int8_convrot.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Animate-2/resolve/main/diffusion_models/wan_animate_2_distill_int8_convrot.safetensors',
    bytes: 16653175528,
    modelIds: ['copy-moves'],
    notes:
      'Copy moves from a video: a still’s person does a driving video’s moves — body, hands and face (Apache-2.0). About 5 min for 5 s on a 24 GB card.',
  },
  {
    id: 'clip-vision-h',
    label: 'CLIP Vision H',
    kind: 'clipvision',
    filename: 'clip_vision_h.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Animate-2/resolve/main/clip_vision/clip_vision_h.safetensors',
    bytes: 1264219396,
    modelIds: ['copy-moves', 'music-dance'],
    notes: 'Reads the still and the driving video for Copy moves.',
  },
  {
    id: 'wan-2.1-vae-bf16',
    label: 'Wan 2.1 VAE',
    kind: 'vae',
    filename: 'Wan2_1_VAE_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Animate-2/resolve/main/vae/Wan2_1_VAE_bf16.safetensors',
    bytes: 253806278,
    modelIds: ['copy-moves', 'lip-sync', 'music-dance', 'clip-realism', 'cut-phantom'],
    notes: 'VAE for Copy moves and Lip-sync.',
  },
  {
    id: 'wan-2.1-i2v-480p-fp8',
    label: 'Wan 2.1 I2V 480p 14B (fp8)',
    kind: 'unet',
    filename: 'wan2.1_i2v_480p_14B_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/diffusion_models/wan2.1_i2v_480p_14B_fp8_scaled.safetensors',
    bytes: 16401356938,
    modelIds: ['lip-sync'],
    notes: 'The video model InfiniteTalk (Lip-sync) runs on.',
  },
  {
    id: 'infinitetalk-single',
    label: 'InfiniteTalk (one speaker)',
    kind: 'patch',
    filename: 'wan2.1_infiniteTalk_single_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/model_patches/wan2.1_infiniteTalk_single_fp16.safetensors',
    bytes: 5125258232,
    modelIds: ['lip-sync'],
    notes:
      'Lip-sync to a recording: a still speaks your audio. About 7 min for 5 s on a 24 GB card.',
  },
  {
    id: 'infinitetalk-multi',
    label: 'InfiniteTalk (two speakers)',
    kind: 'patch',
    filename: 'wan2.1_infiniteTalk_multi_fp16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/model_patches/wan2.1_infiniteTalk_multi_fp16.safetensors',
    bytes: 5124439112,
    modelIds: ['lip-sync'],
    notes:
      'Lip-sync with two people in the still: the one on the right answers the one on the left.',
  },
  {
    id: 'wan-dancer-global',
    label: 'Wan-Dancer global (fp8)',
    kind: 'unet',
    filename: 'wan2.2_dancer_14b_global_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Dancer/resolve/main/diffusion_models/wan2.2_dancer_14b_global_fp8_scaled.safetensors',
    bytes: 18342596856,
    modelIds: ['music-dance'],
    notes: 'Dance to music: plans the dance from the whole song (Apache-2.0).',
  },
  {
    id: 'wan-dancer-local',
    label: 'Wan-Dancer local (fp8)',
    kind: 'unet',
    filename: 'wan2.2_dancer_14b_local_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Dancer/resolve/main/diffusion_models/wan2.2_dancer_14b_local_fp8_scaled.safetensors',
    bytes: 18342596856,
    modelIds: ['music-dance'],
    notes: 'Dance to music: renders each segment at 30 fps.',
  },
  // ── Phantom (Cut: Generate a shot with the Cast) ──────────────
  {
    id: 'wan-phantom-14b-fp8',
    label: 'Phantom 14B (Wan 2.1 subject-to-video, fp8 scaled)',
    kind: 'unet',
    filename: 'Wan2_1-T2V-14B-Phantom_fp8_e4m3fn_scaled_KJ.safetensors',
    url: 'https://huggingface.co/Kijai/WanVideo_comfy_fp8_scaled/resolve/main/T2V/Wan2_1-T2V-14B-Phantom_fp8_e4m3fn_scaled_KJ.safetensors',
    bytes: 15001361458,
    modelIds: ['cut-phantom'],
    notes:
      "Cut → Generate a shot → With the Cast: a clip of her made from her pictures. Uses WAN's umt5 text encoder and the Wan 2.1 VAE.",
  },
  {
    id: 'lightx2v-t2v-14b-distill',
    label: 'lightx2v T2V 14B step-distill LoRA (rank 64)',
    kind: 'lora',
    filename: 'lightx2v_T2V_14B_cfg_step_distill_v2_lora_rank64_bf16.safetensors',
    url: 'https://huggingface.co/Kijai/WanVideo_comfy/resolve/main/Lightx2v/lightx2v_T2V_14B_cfg_step_distill_v2_lora_rank64_bf16.safetensors',
    bytes: 630697104,
    modelIds: ['cut-phantom'],
    notes: 'Makes Phantom shots in 6 steps (about 1½ min instead of 14).',
  },
  {
    id: 'lightx2v-i2v-480p-distill',
    label: 'lightx2v I2V 480p step-distill LoRA',
    kind: 'lora',
    filename: 'lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Wan-Animate-2/resolve/main/loras/lightx2v_I2V_14B_480p_cfg_step_distill_rank64_bf16.safetensors',
    bytes: 738005744,
    modelIds: ['lip-sync', 'music-dance'],
    notes: 'Six-step sampling for Lip-sync.',
  },
  {
    id: 'wav2vec2-chinese-base',
    label: 'wav2vec2 audio encoder (base)',
    kind: 'audioencoder',
    filename: 'wav2vec2-chinese-base_fp16.safetensors',
    url: 'https://huggingface.co/Kijai/wav2vec2_safetensors/resolve/main/wav2vec2-chinese-base_fp16.safetensors',
    bytes: 190115368,
    modelIds: ['lip-sync'],
    notes: 'Reads the recording for InfiniteTalk (the encoder it was trained with; any language).',
  },
  {
    id: 'qwen-edit-relight-lora',
    label: 'Qwen-Image-Edit Relight LoRA',
    kind: 'lora',
    filename: 'Qwen-Edit-Relight.safetensors',
    url: 'https://huggingface.co/dx8152/Qwen-Image-Edit-2509-Relight/resolve/main/Qwen-Edit-Relight.safetensors',
    bytes: 236117032,
    modelIds: ['relight'],
    notes:
      'Relight a still (golden hour, window daylight, lamp at night …) on the Rapid AIO checkpoint (Apache-2.0).',
  },
  {
    id: 'ace-step-1.5-turbo-aio',
    label: 'ACE-Step 1.5 (film scores)',
    kind: 'checkpoint',
    filename: 'ace_step_1.5_turbo_aio.safetensors',
    url: 'https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/checkpoints/ace_step_1.5_turbo_aio.safetensors',
    bytes: 10025478736,
    modelIds: ['ltx-video-2.5'],
    notes:
      'Cut film → Score this film: an original instrumental in the film’s mood (ComfyUI core ACE-Step nodes).',
  },
  {
    id: 'codeformer-face-restore',
    label: 'CodeFormer face restore (talking clips)',
    kind: 'facerestore',
    filename: 'codeformer-v0.1.0.pth',
    url: 'https://huggingface.co/datasets/Gourieff/ReActor/resolve/main/models/facerestore_models/codeformer-v0.1.0.pth',
    modelIds: ['ltx-video-2.5'],
    notes: `The face pass on talking clips (needs the ReActor node pack: ${checksSectionPath()}). Cleans the mouth smears LTX-2.5 leaves while she talks.`,
  },
  {
    id: 'ltx-2.3-id-lora-talkvid',
    label: 'LTX ID-LoRA (Cast voices)',
    kind: 'lora',
    filename: 'ltx-2.3-id-lora-talkvid-3k.safetensors',
    url: 'https://huggingface.co/AviadDahan/LTX-2.3-ID-LoRA-TalkVid-3K/resolve/main/lora_weights.safetensors',
    bytes: 1157884304,
    modelIds: ['ltx-video-2.5'],
    notes:
      'Keeps a Cast voice in talking clips (Cast → Voice). Trained on LTX-2.3; on LTX-2.5 it pulls the voice toward the sample. LTX-2 Community License.',
  },
  {
    id: 'ltx-video-2b-098-distilled',
    label: 'LTX Video 2B 0.9.8 distilled',
    kind: 'checkpoint',
    filename: 'ltxv-2b-0.9.8-distilled.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-2b-0.9.8-distilled.safetensors',
    bytes: 6340744492,
    modelIds: ['ltx-video'],
    notes:
      'Current light-VRAM LTX checkpoint (VAE baked in). Pair with t5xxl_fp16 in text_encoders.',
  },
  {
    id: 'ltx-video-2b-098-distilled-fp8',
    label: 'LTX Video 2B 0.9.8 distilled fp8',
    kind: 'checkpoint',
    filename: 'ltxv-2b-0.9.8-distilled-fp8.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-2b-0.9.8-distilled-fp8.safetensors',
    bytes: 4461695684,
    modelIds: ['ltx-video'],
    notes: 'Quantized 2B distilled — smallest current LTX Install.',
  },
  {
    id: 'ltx-video-13b-098-distilled-fp8',
    label: 'LTX Video 13B 0.9.8 distilled fp8',
    kind: 'checkpoint',
    filename: 'ltxv-13b-0.9.8-distilled-fp8.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-13b-0.9.8-distilled-fp8.safetensors',
    bytes: 15694280140,
    modelIds: ['ltx-video'],
    notes: 'Higher quality than 2B; fp8 fits more VRAM budgets than full 13B.',
  },
  {
    id: 'ltx-video-13b-098-distilled',
    label: 'LTX Video 13B 0.9.8 distilled',
    kind: 'checkpoint',
    filename: 'ltxv-13b-0.9.8-distilled.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltxv-13b-0.9.8-distilled.safetensors',
    bytes: 28579183564,
    modelIds: ['ltx-video'],
    notes: 'Full 13B distilled (~27 GB). Prefer fp8 unless you have the VRAM.',
  },
  {
    id: 'ltx-video',
    label: 'LTX Video 2B v0.9 (legacy)',
    kind: 'checkpoint',
    filename: 'ltx-video-2b-v0.9.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-Video/resolve/main/ltx-video-2b-v0.9.safetensors',
    bytes: 9370442108,
    modelIds: ['ltx-video'],
    notes: 'Original native ComfyUI checkpoint. Prefer 0.9.8 distilled when installing fresh.',
  },
  {
    id: 'ltx-video-t5xxl',
    label: 'T5-XXL fp16 (LTX text encoder)',
    kind: 'clip',
    filename: 't5xxl_fp16.safetensors',
    url: 'https://huggingface.co/comfyanonymous/flux_text_encoders/resolve/main/t5xxl_fp16.safetensors',
    bytes: 9787841024,
    modelIds: ['ltx-video'],
    notes: 'Required companion for LTX 0.9.x checkpoints — place under text_encoders.',
  },

  // ── LTX Video 2.3 ─────────────────────────────────────────────────
  {
    id: 'ltx-video-2-distilled',
    label: 'LTX-2.3 22B distilled',
    kind: 'checkpoint',
    filename: 'ltx-2.3-22b-distilled.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.3/resolve/main/ltx-2.3-22b-distilled.safetensors',
    bytes: 46149345038,
    modelIds: ['ltx-video-2'],
    notes:
      'Primary LTX-2.3 distilled checkpoint (~43 GB). Prefer a library pack for audio-synced graphs.',
  },
  {
    id: 'ltx-video-2-distilled-1.1',
    label: 'LTX-2.3 22B distilled 1.1',
    kind: 'checkpoint',
    filename: 'ltx-2.3-22b-distilled-1.1.safetensors',
    url: 'https://huggingface.co/Lightricks/LTX-2.3/resolve/main/ltx-2.3-22b-distilled-1.1.safetensors',
    bytes: 46149345334,
    modelIds: ['ltx-video-2'],
    notes: 'Updated distilled 1.1 weights when available.',
  },
  {
    id: 'ltx-video-2-gemma',
    label: 'Gemma 3 12B (fp8) for LTX-2.3',
    kind: 'clip',
    filename: 'gemma_3_12B_it_fp8_scaled.safetensors',
    url: 'https://huggingface.co/Comfy-Org/ltx-2.3/resolve/main/split_files/text_encoders/gemma_3_12B_it_fp8_scaled.safetensors',
    bytes: 13205434827,
    modelIds: ['ltx-video-2'],
    notes: 'LTX-2.3 text encoder — place under text_encoders/.',
  },

  // ── Stable Audio ──────────────────────────────────────────────────
  {
    id: 'stable-audio-open',
    label: 'Stable Audio Open 1.0',
    kind: 'checkpoint',
    filename: 'stable-audio-open-1.0.safetensors',
    url: 'https://huggingface.co/Comfy-Org/stable-audio-open-1.0_repackaged/resolve/main/stable-audio-open-1.0.safetensors',
    bytes: 4853889016,
    sha256: '7b20458a071231aaf32613b6fbc7945f28f34dbba4f295bb49bad56f5f66b57e',
    modelIds: [...NATIVE_AUDIO_MODEL_IDS],
    notes:
      'Official Comfy-Org checkpoint for native text-to-audio. Put this in checkpoints/. Pair with t5-base in text_encoders when the graph uses a separate CLIPLoader.',
  },
  {
    id: 'stable-audio-t5-base',
    label: 'T5-Base text encoder (Stable Audio)',
    kind: 'clip',
    filename: 't5-base.safetensors',
    url: 'https://huggingface.co/google-t5/t5-base/resolve/main/model.safetensors',
    bytes: 891646390,
    modelIds: [...NATIVE_AUDIO_MODEL_IDS],
    notes:
      'Required companion for official Stable Audio Open templates — place under text_encoders.',
  },

  // ── Hunyuan 3D ────────────────────────────────────────────────────
  {
    id: 'hunyuan3d-dit-v2',
    label: 'Hunyuan3D 2.0 DiT (single view)',
    kind: 'checkpoint',
    filename: 'hunyuan3d-dit-v2.safetensors',
    url: 'https://huggingface.co/Comfy-Org/hunyuan3D_2.0_repackaged/resolve/main/split_files/hunyuan3d-dit-v2_fp16.safetensors',
    bytes: 4928151562,
    modelIds: [...NATIVE_MESH_MODEL_IDS],
    notes:
      'Native Comfy image→mesh checkpoint (Image Only Checkpoint Loader). Saved under checkpoints/ with the filename official templates look up.',
  },
  {
    id: 'hunyuan3d-dit-v2-mv',
    label: 'Hunyuan3D 2.0 DiT multi-view',
    kind: 'checkpoint',
    filename: 'hunyuan3d-dit-v2-mv.safetensors',
    url: 'https://huggingface.co/Comfy-Org/hunyuan3D_2.0_repackaged/resolve/main/split_files/hunyuan3d-dit-v2-mv_fp16.safetensors',
    bytes: 4928151562,
    modelIds: [...NATIVE_MESH_MODEL_IDS],
    notes: 'Use when the pack graph takes front/left/back/right stills. Same checkpoints/ folder.',
  },
  {
    id: 'hunyuan3d-dit-v2-mv-turbo',
    label: 'Hunyuan3D 2.0 DiT multi-view turbo',
    kind: 'checkpoint',
    filename: 'hunyuan3d-dit-v2-mv-turbo.safetensors',
    url: 'https://huggingface.co/Comfy-Org/hunyuan3D_2.0_repackaged/resolve/main/split_files/hunyuan3d-dit-v2-mv-turbo_fp16.safetensors',
    bytes: 4930777530,
    modelIds: [...NATIVE_MESH_MODEL_IDS],
    notes: 'Faster distilled MV twin — CFG 1 with a Flux guidance node on official turbo graphs.',
  },

  // ── ControlNet ────────────────────────────────────────────────────
  {
    id: 'controlnet-sd15-canny',
    label: 'ControlNet SD1.5 Canny (fp16)',
    kind: 'controlnet',
    filename: 'control_v11p_sd15_canny_fp16.safetensors',
    url: 'https://huggingface.co/comfyanonymous/ControlNet-v1-1_fp16_safetensors/resolve/main/control_v11p_sd15_canny_fp16.safetensors',
    bytes: 722601100,
    modelIds: ['default', 'sdxl'],
  },
  {
    id: 'controlnet-sd15-openpose',
    label: 'ControlNet SD1.5 OpenPose (fp16)',
    kind: 'controlnet',
    filename: 'control_v11p_sd15_openpose_fp16.safetensors',
    url: 'https://huggingface.co/comfyanonymous/ControlNet-v1-1_fp16_safetensors/resolve/main/control_v11p_sd15_openpose_fp16.safetensors',
    bytes: 722601100,
    modelIds: ['default', 'sdxl'],
  },
  {
    id: 'controlnet-sd15-depth',
    label: 'ControlNet SD1.5 Depth (fp16)',
    kind: 'controlnet',
    filename: 'control_v11f1p_sd15_depth_fp16.safetensors',
    url: 'https://huggingface.co/comfyanonymous/ControlNet-v1-1_fp16_safetensors/resolve/main/control_v11f1p_sd15_depth_fp16.safetensors',
    bytes: 722601100,
    modelIds: ['default', 'sdxl'],
  },
  {
    id: 'controlnet-union-sdxl',
    label: 'ControlNet Union SDXL',
    kind: 'controlnet',
    filename: 'controlnet-union-sdxl-1.0.safetensors',
    url: 'https://huggingface.co/xinsir/controlnet-union-sdxl-1.0/resolve/main/diffusion_pytorch_model.safetensors',
    bytes: 2512030408,
    modelIds: ['sdxl'],
    notes: 'Saved as controlnet-union-sdxl-1.0.safetensors under models/controlnet.',
  },
  {
    id: 'controlnet-qwen-instantx-union',
    label: 'Qwen Image InstantX ControlNet Union',
    kind: 'controlnet',
    filename: 'Qwen-Image-InstantX-ControlNet-Union.safetensors',
    url: 'https://huggingface.co/Comfy-Org/Qwen-Image-InstantX-ControlNets/resolve/main/split_files/controlnet/Qwen-Image-InstantX-ControlNet-Union.safetensors',
    bytes: 3543348019,
    sha256: 'd51dca0073366a675108d5b83c3b7ef941cf2214c9a1c95c23f1e9a228ddbdb0',
    modelIds: [...QWEN_SHARED_MODELS],
    notes:
      'Short/Story pose ControlNet for Qwen Edit / Lightning. Auto-picked from Comfy inventory when installed; optional map e.g. qwen-image-edit-2511-lightning-8=Qwen-Image-InstantX-ControlNet-Union.safetensors',
  },
];

export function getCatalogAsset(id: string): ComfyCatalogAsset | undefined {
  return COMFY_ASSET_CATALOG.find(entry => entry.id === id);
}

export function catalogAssetsForModel(modelId: string): ComfyCatalogAsset[] {
  const needle = modelId.trim();
  if (!needle) {
    return [];
  }
  // Exact id only for most families — prefix match would pull wan-video 14B splits onto
  // wan-video-rapid-aio / wan-video-lightning-4. Qwen is one shared ControlNet/VAE family:
  // any qwen-* model may use assets tagged with any qwen-* id.
  return COMFY_ASSET_CATALOG.filter(entry =>
    entry.modelIds.some(id => {
      const tagged = String(id);
      if (tagged === needle || tagged === 'default') {
        return true;
      }
      return /^qwen-/i.test(needle) && /^qwen-/i.test(tagged);
    })
  );
}

export function assetIsDownloadable(asset: ComfyCatalogAsset): boolean {
  return Boolean(asset.url && isAllowlistedAssetUrl(asset.url));
}

export function catalogAssetsByKind(
  kind: ComfyAssetKind,
  catalog: readonly ComfyCatalogAsset[] = COMFY_ASSET_CATALOG
): ComfyCatalogAsset[] {
  return catalog.filter(entry => entry.kind === kind);
}
