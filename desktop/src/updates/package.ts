import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, open } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { app, autoUpdater, net } from 'electron';
import { AppUpdater } from 'electron-updater';
import type { DownloadUpdateOptions } from 'electron-updater/out/AppUpdater';
import type { VerifiedDesktopUpdate } from './contracts';
import { updateFeed } from './feed';

const run = promisify(execFile);

async function removeVerificationFiles(folder: string): Promise<void> {
  // Remove the on-disk app.asar as a file, outside Electron's virtual filesystem.
  await run('/bin/rm', ['-rf', folder]);
}

/** Reuse release discovery and manifest parsing without handing a check to Squirrel. */
export class DesktopReleaseSource extends AppUpdater {
  private verified: VerifiedDesktopUpdate | null = null;

  constructor() {
    super(null);
    this.autoDownload = false;
    this.on('error', () => { /* The caller handles the rejected check or download. */ });
  }

  async latest() {
    this.setFeedURL({ provider: 'generic', url: await updateFeed() });
    const result = await this.checkForUpdates();
    return result?.isUpdateAvailable ? result.updateInfo : null;
  }

  async prepare(): Promise<VerifiedDesktopUpdate> {
    this.verified = null;
    await this.downloadUpdate();
    if (!this.verified) throw new Error('The Mac package did not pass verification.');
    return this.verified;
  }

  protected async doDownloadUpdate(options: DownloadUpdateOptions) {
    const { info, provider } = options.updateInfoAndProvider;
    const archive = provider.resolveFiles(info).find(file => file.url.pathname.endsWith('-arm64.zip'));
    if (!archive?.info.sha512) throw new Error('The Mac release has no ZIP checksum.');
    const folder = await mkdtemp(join(app.getPath('userData'), 'desktop-update-'));
    try {
      const file = join(folder, 'update.zip');
      const response = await net.fetch(archive.url.href, {
        headers: options.requestHeaders as HeadersInit,
        signal: AbortSignal.timeout(10 * 60_000),
      });
      if (!response.ok || !response.body) throw new Error(`The Mac download failed (${response.status}).`);
      await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), createWriteStream(file, { mode: 0o400 }));
      await verifyPackage(file, archive.info.sha512, info.version, folder);
      const bridge = (info as { panelsBridgeVersion?: unknown }).panelsBridgeVersion;
      this.verified = {
        file, folder, version: info.version, sha512: archive.info.sha512,
        bridgeVersion: typeof bridge === 'number' && Number.isSafeInteger(bridge) && bridge > 0 ? bridge : 0,
      };
      return { updateFile: file };
    } catch (error) {
      await removeVerificationFiles(folder).catch(cleanupError =>
        console.warn('Desktop update: could not remove failed download', cleanupError));
      throw error;
    }
  }

  quitAndInstall(): void {
    throw new Error('A verified Mac package must go through the native installer.');
  }
}

async function hashFile(stream: AsyncIterable<Buffer>): Promise<string> {
  const hash = createHash('sha512');
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('base64');
}

async function verifyPackage(file: string, sha512: string, version: string, folder: string): Promise<void> {
  if (await hashFile(createReadStream(file)) !== sha512) throw new Error('The Mac ZIP checksum did not match.');
  const unpacked = join(folder, 'check');
  await run('/usr/bin/ditto', ['-x', '-k', file, unpacked]);
  try {
    const installed = resolve(process.resourcesPath, '../..');
    const { stdout, stderr } = await run('/usr/bin/codesign', ['-d', '-r-', installed]);
    const requirement = (stdout + stderr).match(/^designated => (.+)$/m)?.[1];
    if (!requirement) throw new Error('The running Mac app has no signing requirement.');
    const bundle = join(unpacked, 'Panels.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
    // The equals prefix tells codesign to parse an inline requirement instead of opening a file.
    await run('/usr/bin/codesign', ['--verify', '-R', `=${requirement}`, bundle]);
    const { stdout: bundleVersion } = await run('/usr/bin/plutil', [
      '-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(bundle, 'Contents', 'Info.plist'),
    ]);
    if (bundleVersion.trim() !== version) throw new Error('The signed Mac bundle version did not match the offer.');
  } finally {
    await removeVerificationFiles(unpacked).catch(error =>
      console.warn('Desktop update: could not remove verification copy', error));
  }
}

/** Squirrel only sees the approved ZIP, via a private feed for the life of this request. */
export async function prepareNativeInstall(candidate: VerifiedDesktopUpdate): Promise<void> {
  const file = await open(candidate.file, 'r');
  const token = randomBytes(32).toString('hex');
  let rejectDownload: (error: Error) => void = () => {};
  const feed = createServer((request, response) => {
    if (request.url === `/${token}`) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ url: `http://127.0.0.1:${(feed.address() as AddressInfo).port}/${token}.zip` }));
    } else if (request.url === `/${token}.zip`) {
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': size });
      void pipeline(file.createReadStream({ start: 0, autoClose: false }), response).catch(rejectDownload);
    } else {
      response.writeHead(404).end();
    }
  });
  let size = 0;
  try {
    const digest = await hashFile(file.createReadStream({ start: 0, autoClose: false }));
    if (digest !== candidate.sha512) throw new Error('The verified Mac ZIP changed before install.');
    size = (await file.stat()).size;
    await new Promise<void>((resolve, reject) => {
      feed.once('error', reject);
      feed.listen(0, '127.0.0.1', resolve);
    });
    await new Promise<void>((resolve, reject) => {
      const complete = (error?: Error) => {
        autoUpdater.removeListener('update-downloaded', downloaded);
        autoUpdater.removeListener('update-not-available', unavailable);
        autoUpdater.removeListener('error', complete);
        if (error) reject(error);
        else resolve();
      };
      const downloaded = () => complete();
      const unavailable = () => complete(new Error('macOS did not accept the Mac update.'));
      rejectDownload = complete;
      autoUpdater.once('update-downloaded', downloaded);
      autoUpdater.once('update-not-available', unavailable);
      autoUpdater.once('error', complete);
      try {
        autoUpdater.setFeedURL({ url: `http://127.0.0.1:${(feed.address() as AddressInfo).port}/${token}` });
        autoUpdater.checkForUpdates();
      } catch (error) { complete(error as Error); }
    });
  } finally {
    feed.close();
    feed.closeAllConnections();
    await file.close();
  }
}
