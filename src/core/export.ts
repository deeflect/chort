import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export type ExportFormat = 'png' | 'jpg' | 'webp' | 'pdf' | 'svg' | 'mp4' | 'webm';
export type VideoFormat = 'mp4' | 'webm';
export type Capture = (file: string, nodeId: string, format: Exclude<ExportFormat, VideoFormat>, scale: number, options?: { maxLongEdge?: number; maxAspect?: number; state?: string; theme?: string }) => Promise<{ bytes: Uint8Array; mime: string }>;
export type RecordVideo = (file: string, nodeId: string, format: VideoFormat, scale: number, seconds: number) => Promise<{ bytes: Uint8Array; mime: string }>;

export const VIDEO_FPS = 30;
export const isVideo = (format: string): format is VideoFormat => format === 'mp4' || format === 'webm';

export function checkVideo(seconds: number, scale: number, longEdge?: number) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 60) throw Error('Video length must be 1 to 60 seconds');
  if (!Number.isFinite(scale) || scale <= 0 || scale > 2) throw Error('Video scale must be above 0 and at most 2');
  if (longEdge !== undefined && longEdge * scale > 3840) throw Error(`Video would be ${Math.round(longEdge * scale)} px on its long edge; the limit is 3840 px. Lower the scale.`);
}

export function ffmpegArgs(format: VideoFormat, out: string) {
  const input = ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(VIDEO_FPS), '-i', '-'];
  const even = ['-pix_fmt', 'yuv420p', '-vf', 'scale=in_range=pc:out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-color_range', 'tv'];
  return format === 'mp4'
    ? [...input, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', ...even, '-movflags', '+faststart', out]
    : [...input, '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', ...even, out];
}

export async function findFfmpeg(candidates = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']) {
  for (const path of candidates) if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  return null;
}

// Pipes JPEG frames from `frames` into ffmpeg and returns the encoded file.
export async function encodeVideo(format: VideoFormat, frames: (write: (jpeg: Uint8Array) => Promise<void>) => Promise<void>, lookup: () => Promise<string | null> = findFfmpeg) {
  const ffmpeg = await lookup();
  if (!ffmpeg) throw Error('Video export needs ffmpeg. Install it (macOS: brew install ffmpeg) and try again.');
  const dir = await mkdtemp(join(tmpdir(), 'chort-video-'));
  try {
    const out = join(dir, `export.${format}`);
    const child = spawn(ffmpeg, ffmpegArgs(format, out), { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
    const exited = new Promise<number | null>((done, fail) => { child.on('error', fail); child.on('close', done); });
    let broken: Error | undefined;
    child.stdin.on('error', error => { broken = error; });
    try {
      await frames(async jpeg => {
        if (broken) throw broken;
        if (!child.stdin.write(jpeg)) await new Promise<void>(done => { child.stdin.once('drain', done); child.stdin.once('close', done); });
      });
    } catch (error) { child.kill('SIGKILL'); await exited.catch(() => {}); throw error; }
    child.stdin.end();
    const code = await exited;
    if (code !== 0) throw Error(`ffmpeg failed: ${stderr.trim().split('\n').at(-1) || `exit ${code}`}`);
    return new Uint8Array(await readFile(out));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function createExporter({ capture, record }: { capture: Capture; record?: RecordVideo }) {
  return {
    async render(file: string, nodeId: string, format: ExportFormat, scale = 1, seconds = 5, options?: { maxLongEdge?: number; maxAspect?: number; state?: string; theme?: string }) {
      if (isVideo(format)) {
        if (!record) throw Error('Video export unavailable');
        checkVideo(seconds, scale);
        return record(file, nodeId, format, scale, seconds);
      }
      if (!['png', 'jpg', 'webp', 'pdf', 'svg'].includes(format)) throw Error('Unsupported export format');
      if (!Number.isFinite(scale) || scale <= 0 || scale > 4) throw Error('Export scale must be between 0 and 4');
      return capture(file, nodeId, format, scale, options);
    },
  };
}
