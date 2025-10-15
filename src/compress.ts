import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { NodeIO, Logger } from '@gltf-transform/core';
import { KHRDracoMeshCompression, KHRMeshQuantization, EXTTextureWebP, EXTTextureAVIF } from '@gltf-transform/extensions';
import { textureCompress, draco, quantize, dedup, prune, weld } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';

const ONE_MB = 1024 * 1024;

interface CompressConfig {
  maxIterations: number;
  targetBytes: number;
  initialMaxTexture: number;
  minMaxTexture: number;
  qualityStart: number;
  qualityMin: number;
  qualityStep: number;
  dracoEncodeSpeed: number;
  useSimplify: boolean;
}

const defaultConfig: CompressConfig = {
  maxIterations: 12,
  targetBytes: ONE_MB,
  initialMaxTexture: 1024,
  minMaxTexture: 128,
  qualityStart: 80,
  qualityMin: 30,
  qualityStep: 10,
  dracoEncodeSpeed: 7,
  useSimplify: false,
};

function formatMB(n: number): string {
  return (n / ONE_MB).toFixed(2) + ' MB';
}

async function ensureDirs(filePath: string) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
}

export interface CompressHooks {
  onLog?: (message: string) => void;
}

export async function compressGLB(inputPath: string, outputPath: string, userConfig: Partial<CompressConfig> = {}, hooks: CompressHooks = {}) {
  const cfg: CompressConfig = { ...defaultConfig, ...userConfig };

  const io = new NodeIO()
    .registerExtensions([KHRDracoMeshCompression, KHRMeshQuantization, EXTTextureWebP, EXTTextureAVIF])
    .registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
    });

  const logger = new Logger(Logger.Verbosity.INFO);
  io.setLogger(logger);

  const emit = (msg: string) => {
    if (hooks.onLog) hooks.onLog(msg);
    console.log(msg);
  };

  const originalSize = (await fs.promises.stat(inputPath)).size;
  let bestBytes = originalSize;

  let maxTex = cfg.initialMaxTexture;
  let quality = cfg.qualityStart;
  let compressNormals = false; // erst später aggressiver
  let noProgressCount = 0;
  let lastBytes = Number.MAX_SAFE_INTEGER;

  for (let i = 0; i < cfg.maxIterations; i++) {
    emit(`Starte Durchlauf ${i + 1}/${cfg.maxIterations} …`);
    // Re-read original each pass to avoid compounding artifacts.
    const passDoc = await io.read(inputPath);

    // Initial cleanup to remove unused data.
    await passDoc.transform(dedup(), prune(), weld());

    // Texture compression (WebP), resizing down to maxTex while preserving aspect.
    await passDoc.transform(
      textureCompress({
        encoder: sharp,
        targetFormat: 'webp',
        resize: [maxTex, maxTex],
        quality,
        effort: 80,
        // Zuerst Normalmaps auslassen, später optional mitnehmen.
        slots: compressNormals ? undefined : /^(?!normalTexture).*$/,
      })
    );

    // Quantize attributes to reduce precision (and size).
    await passDoc.transform(
      quantize({
        quantizePosition: maxTex <= 256 ? 10 : 12,
        quantizeNormal: maxTex <= 256 ? 8 : 10,
        quantizeTexcoord: maxTex <= 256 ? 8 : 10,
        quantizeColor: 8,
        quantizeWeight: 8,
        quantizeGeneric: 12,
      })
    );

    // Draco compression with slightly faster encode speed.
    await passDoc.transform(
      draco({ encodeSpeed: cfg.dracoEncodeSpeed })
    );

    // Optional: vereinfachen, wenn aktiv.
    if (cfg.useSimplify) {
      try {
        const { MeshoptSimplifier } = await import('meshoptimizer');
        const { simplify } = await import('@gltf-transform/functions');
        // 80% behalten, danach ggf. aggressiver.
        await passDoc.transform((simplify as any)({ simplifier: MeshoptSimplifier, ratio: 0.8, error: 0.001 }));
      } catch {
        // meshoptimizer nicht verfügbar – ignoriere.
      }
    }

    // Final cleanup.
    await passDoc.transform(prune(), dedup());

    await ensureDirs(outputPath);
    await io.write(outputPath, passDoc);

    const outBytes = (await fs.promises.stat(outputPath)).size;
    if (outBytes < bestBytes) bestBytes = outBytes;

    emit(`Pass ${i + 1}: size ${formatMB(outBytes)} (target < ${formatMB(cfg.targetBytes)}) [maxTex=${maxTex}, quality=${quality}]`);

    if (outBytes <= cfg.targetBytes) {
      emit('Ziel erreicht.');
      return;
    }

    // Fortschritt prüfen
    if (outBytes >= lastBytes - 1024) {
      noProgressCount++;
    } else {
      noProgressCount = 0;
    }
    lastBytes = outBytes;

    // Parameter eskalieren für nächsten Durchlauf.
    if (maxTex > cfg.minMaxTexture) {
      maxTex = Math.max(cfg.minMaxTexture, Math.floor(maxTex / 2));
    } else if (quality > cfg.qualityMin) {
      quality = Math.max(cfg.qualityMin, quality - cfg.qualityStep);
    } else if (!compressNormals) {
      // Jetzt auch Normalmaps komprimieren.
      compressNormals = true;
    } else if (cfg.dracoEncodeSpeed > 1) {
      // Langsamer = bessere Kompression.
      cfg.dracoEncodeSpeed = Math.max(1, cfg.dracoEncodeSpeed - 2);
    } else if (!cfg.useSimplify) {
      // Letzte Eskalation: Geometrie vereinfachen (falls lib vorhanden).
      cfg.useSimplify = true;
    }

    // Sicherheitsabbruch: keine Verbesserung über mehrere Durchläufe.
    if (noProgressCount >= 3) {
      emit(`Keine weitere Verkleinerung erkennbar. Bestes Ergebnis: ${formatMB(bestBytes)}.`);
      return;
    }
  }

  emit(`Warnung: Ziel nicht erreicht. Bestes Ergebnis: ${formatMB(bestBytes)}.`);
}

// Simple CLI
if (process.argv[1] && path.basename(process.argv[1]).includes('compress')) {
  const inIdx = process.argv.indexOf('--in');
  const outIdx = process.argv.indexOf('--out');
  const targetIdx = process.argv.indexOf('--targetMB');
  const input = inIdx > -1 ? process.argv[inIdx + 1] : undefined;
  const output = outIdx > -1 ? process.argv[outIdx + 1] : undefined;
  const targetMB = targetIdx > -1 ? Number(process.argv[targetIdx + 1]) : 1;

  if (!input || !output) {
    console.error('Usage: npm run compress -- --in input.glb --out output.glb [--targetMB 1]');
    process.exit(1);
  }

  compressGLB(input, output, { targetBytes: Math.max(1, targetMB) * ONE_MB })
    .catch((e) => { console.error(e); process.exit(1); });
}


