import { ModelCategory, ModelRuntime, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export const VERIFIED_MODEL_REGISTRY = [
  // Speech-to-Text Models (whisper.cpp JNI — Whisper Multilingual GGML .bin)
  {
    modelKey: 'whisper-tiny-multilingual-ggml',
    name: 'Whisper Tiny Multilingual (GGML Q5_1)',
    category: ModelCategory.SPEECH_TO_TEXT,
    runtime: ModelRuntime.WHISPER_CPP_GGML,
    version: '1.0.0',
    description:
      'Ultra-fast whisper.cpp GGML quantized model supporting English, Hindi, and Hinglish on 3–4 GB RAM devices.',
    supportedLanguages: ['en', 'hi', 'hinglish', 'auto-detect'],
    supportedAbis: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
    minRamMb: 2500,
    sizeBytes: BigInt(32_152_673),
    requiredFreeBytes: BigInt(80_000_000),
    downloadUrl:
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny-q5_1.bin',
    sha256Checksum: '818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7',
    license: 'MIT (OpenAI Whisper / whisper.cpp)',
    recommendedTier: 'Low-memory (4 GB RAM)',
  },
  {
    modelKey: 'whisper-base-multilingual-ggml',
    name: 'Whisper Base Multilingual (GGML)',
    category: ModelCategory.SPEECH_TO_TEXT,
    runtime: ModelRuntime.WHISPER_CPP_GGML,
    version: '1.0.0',
    description:
      'Recommended balanced whisper.cpp GGML model with strong Hindi, English, and Hinglish accuracy on 4–6 GB+ RAM devices.',
    supportedLanguages: ['en', 'hi', 'hinglish', 'auto-detect'],
    supportedAbis: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
    minRamMb: 3800,
    sizeBytes: BigInt(147_951_465),
    requiredFreeBytes: BigInt(250_000_000),
    downloadUrl:
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
    sha256Checksum: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
    license: 'MIT (OpenAI Whisper / whisper.cpp)',
    recommendedTier: 'Balanced (4–6 GB+ RAM)',
  },
  {
    modelKey: 'whisper-small-multilingual-ggml',
    name: 'Whisper Small Multilingual (GGML Q5_1)',
    category: ModelCategory.SPEECH_TO_TEXT,
    runtime: ModelRuntime.WHISPER_CPP_GGML,
    version: '1.0.0',
    description:
      'High-accuracy multilingual whisper.cpp GGML model for noisy rooms, Hindi & Hinglish code-switching on 6–8 GB+ phones.',
    supportedLanguages: ['en', 'hi', 'hinglish', 'auto-detect'],
    supportedAbis: ['arm64-v8a', 'x86_64'],
    minRamMb: 5800,
    sizeBytes: BigInt(190_085_487),
    requiredFreeBytes: BigInt(320_000_000),
    downloadUrl:
      'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    sha256Checksum: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
    license: 'MIT (OpenAI Whisper / whisper.cpp)',
    recommendedTier: 'High-accuracy (6–8 GB+ RAM)',
  },

  // Text AI / LLM Models (llama.cpp Android JNI — Unified GGUF)
  {
    modelKey: 'qwen3-1.7b-instruct-q4-gguf',
    name: 'Qwen 3 1.7B Instruct (GGUF Q4_K_M)',
    category: ModelCategory.TEXT_LLM,
    runtime: ModelRuntime.LLAMA_CPP_GGUF,
    version: '1.0.0',
    description:
      'Recommended Qwen 3 1.7B GGUF model via llama.cpp JNI for Daily Summaries, tasks, decisions, ideas, commitments, events & Ask AI.',
    supportedLanguages: ['en', 'hi', 'hinglish'],
    supportedAbis: ['arm64-v8a', 'x86_64'],
    minRamMb: 5200,
    sizeBytes: BigInt(1_107_409_472),
    requiredFreeBytes: BigInt(1_500_000_000),
    downloadUrl:
      'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf',
    sha256Checksum: 'b139949c5bd74937ad8ed8c8cf3d9ffb1e99c866c823204dc42c0d91fa181897',
    license: 'Apache-2.0',
    recommendedTier: 'Recommended (6 GB+ RAM)',
  },
  {
    modelKey: 'llama-3.2-1b-instruct-q4-gguf',
    name: 'Llama 3.2 1B Instruct (GGUF Q4_K_M)',
    category: ModelCategory.TEXT_LLM,
    runtime: ModelRuntime.LLAMA_CPP_GGUF,
    version: '1.0.0',
    description:
      'Fast quantized GGUF model powered by llama.cpp for transcript extraction, tasks, decisions, and Q&A on 4 GB+ devices.',
    supportedLanguages: ['en', 'hi'],
    supportedAbis: ['arm64-v8a', 'x86_64'],
    minRamMb: 3500,
    sizeBytes: BigInt(807_694_464),
    requiredFreeBytes: BigInt(1_100_000_000),
    downloadUrl:
      'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/Llama-3.2-1B-Instruct-Q4_K_M.gguf',
    sha256Checksum: '6f85a640a97cf2bf5b8e764087b1e83da0fdb51d7c9fab7d0fece9385611df83',
    license: 'Llama 3.2 Community License',
    recommendedTier: 'Low-memory (4 GB RAM)',
  },
  {
    modelKey: 'qwen-2.5-1.5b-instruct-q4-gguf',
    name: 'Qwen 2.5 1.5B Instruct (GGUF Q4_K_M)',
    category: ModelCategory.TEXT_LLM,
    runtime: ModelRuntime.LLAMA_CPP_GGUF,
    version: '1.0.0',
    description:
      'Balanced Qwen 2.5 GGUF model via llama.cpp JNI for multilingual daily summaries and structured extraction.',
    supportedLanguages: ['en', 'hi', 'hinglish'],
    supportedAbis: ['arm64-v8a', 'x86_64'],
    minRamMb: 5000,
    sizeBytes: BigInt(1_117_320_736),
    requiredFreeBytes: BigInt(1_500_000_000),
    downloadUrl:
      'https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf',
    sha256Checksum: '6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e',
    license: 'Apache-2.0',
    recommendedTier: 'Mid-range (6 GB+ RAM)',
  },
];

async function main() {
  for (const model of VERIFIED_MODEL_REGISTRY) {
    await prisma.aIModel.upsert({
      where: { modelKey: model.modelKey },
      update: model,
      create: model,
    });
  }
  console.log(`Seeded ${VERIFIED_MODEL_REGISTRY.length} verified STT & LLM models.`);
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
