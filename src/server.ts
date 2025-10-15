import express from 'express';
import multer from 'multer';
import archiver from 'archiver';
import path from 'node:path';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { compressGLB } from './compress.js';

const app = express();
const uploadsDir = path.join(process.cwd(), 'uploads');
const outputsDir = path.join(process.cwd(), 'outputs');
const upload = multer({ dest: uploadsDir });

async function ensureDirs() {
  await fs.promises.mkdir(uploadsDir, { recursive: true });
  await fs.promises.mkdir(outputsDir, { recursive: true });
}

// Simple in-memory job event bus for SSE logs
const jobBus = new Map<string, EventEmitter>();
function getJob(jobId: string): EventEmitter {
  let em = jobBus.get(jobId);
  if (!em) { em = new EventEmitter(); jobBus.set(jobId, em); }
  return em;
}
function endJob(jobId: string) {
  const em = jobBus.get(jobId);
  if (em) {
    em.removeAllListeners();
    jobBus.delete(jobId);
  }
}

function resolvePublicDir(): string {
  const candidates = [
    path.join(process.cwd(), 'public'),
    path.join(__dirname, '../public'),
    path.join(__dirname, '../../public'),
    path.join((process as any).resourcesPath || '', 'public'),
  ];
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) return p; } catch {}
  }
  return path.join(process.cwd(), 'public');
}

app.use(express.static(resolvePublicDir()));

// Live logs over SSE
app.get('/api/logs/:jobId', (req, res) => {
  const jobId = req.params.jobId;
  if (!jobId) return res.status(400).end();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const em = getJob(jobId);
  const onLog = (msg: string) => {
    res.write(`data: ${msg.replace(/\n/g, ' ')}\n\n`);
  };
  const onDone = () => {
    res.write(`event: done\n`);
    res.write(`data: ok\n\n`);
    res.end();
    endJob(jobId);
  };
  em.on('log', onLog);
  em.once('done', onDone);

  req.on('close', () => {
    em.off('log', onLog);
    em.off('done', onDone);
  });
});

app.post('/api/compress', upload.single('file'), async (req, res) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No file uploaded' });

    const targetMB = Number(req.body?.targetMB ?? 1);
    const jobId = (req.body?.jobId as string) || '';
    const em = jobId ? getJob(jobId) : null;
    const inputPath = file.path;
    const outputPath = path.join(outputsDir, `${path.parse(file.originalname).name}.compressed.glb`);

    const logs: string[] = [];
    await compressGLB(
      inputPath,
      outputPath,
      { targetBytes: Math.max(1, targetMB) * 1024 * 1024 },
      { onLog: (m) => { logs.push(m); em?.emit('log', m); } }
    );

    const outBuf = await fs.promises.readFile(outputPath);
    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(outputPath)}"`);
    res.setHeader('X-Debug-Logs', encodeURIComponent(JSON.stringify(logs)));
    res.send(outBuf);
    em?.emit('done');
  } catch (e: any) {
    console.error('Compression error:', e);
    res.status(500).json({ error: 'Compression failed', detail: String(e?.message || e) });
  }
});

app.post('/api/compress-batch', upload.array('files', 50), async (req, res) => {
  try {
    const files = (req.files as Express.Multer.File[]) || [];
    if (!files.length) return res.status(400).json({ error: 'No files uploaded' });
    const targetMB = Number(req.body?.targetMB ?? 1);
    const jobId = (req.body?.jobId as string) || '';
    const em = jobId ? getJob(jobId) : null;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="compressed_glb.zip"');
    const zip = archiver('zip', { zlib: { level: 9 } });
    zip.on('error', (err: Error) => { throw err; });
    zip.pipe(res);

    for (const f of files) {
      const inputPath = f.path;
      const outPath = path.join(outputsDir, `${path.parse(f.originalname).name}.compressed.glb`);
      await compressGLB(
        inputPath,
        outPath,
        { targetBytes: Math.max(1, targetMB) * 1024 * 1024 },
        { onLog: (m) => em?.emit('log', m) }
      );
      zip.file(outPath, { name: path.basename(outPath) });
    }

    await zip.finalize();
    em?.emit('done');
  } catch (e: any) {
    console.error('Batch compression error:', e);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Batch compression failed', detail: String(e?.message || e) });
    }
  }
});

export async function startServer(port?: number): Promise<{ port: number }> {
  const desired = Number(port || process.env.PORT || 3000);
  await ensureDirs();
  return await new Promise((resolve, reject) => {
    const server = app.listen(desired, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : desired;
      console.log(`Server running at http://localhost:${actualPort}`);
      resolve({ port: actualPort });
    }).on('error', (err) => reject(err));
  });
}

if (!process.env.ELECTRON_APP) {
  startServer().catch((e) => { console.error(e); process.exit(1); });
}


