/** Bind the actual uploaded ZIPs and inner sealed Linux payload before publication. */
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { check_head_review } from '../../ios_compatibility/check.ts';
import { is_record } from '../../core/records.ts';
import { CLIENT_COMPATIBILITY } from '../../client_versions/policy.ts';
import { sha256_file } from '../backup/evidence.ts';
import { replace_existing_json } from '../updates/attempts.ts';
import { with_zip_member } from '../updates/zip.ts';
import { parse_optional_runtime_contract } from '../updates/logic/runtime_contract.ts';
import {
  SUPPORTED_UPDATE_SCHEMA_FLOOR,
  UPDATE_ARTIFACT_RETENTION_DAYS,
} from '../updates/configuration.ts';
import {
  MAC_RUNTIME_ARCHIVE_NAME,
  MAX_MAC_RUNTIME_ARCHIVE_BYTES,
} from '../updates/machine/configuration.ts';
import type {
  PublishedLinuxExecutorUpdate,
  PublishedMacUpdate,
  PublishedUpdate,
} from '../updates/contracts.ts';
import {
  APP_ARCHIVE_NAME,
  APP_FORMAT,
  ARCHIVE_MAX_COMPRESSED_BYTES,
  PUBLICATION_RECEIPT_NAME,
  RUNTIME_INVENTORY_PATH,
} from './configuration.ts';
import { extract_app_archive, inspect_mac_archive, remove_owned_tree } from './archive.ts';
import { MacArchiveInspectionUnsettled } from './contracts.ts';
import { digest_app_source, validate_app_manifest } from './identity.ts';
import type { ReleaseExecution } from './contracts.ts';
import { manifest_identity } from './logic/manifest.ts';
import { migration_frontier, read_migration_graph } from './migrations.ts';
import { assert_release_execution } from './process.ts';
import {
  publication_id,
  publication_json_file,
  require_clean_publication_source,
  require_publication_run,
} from './publication_identity.ts';
import type { PublicationSourceRun } from './publication_contracts.ts';
import { mac_home_receipt_options, validate_mac_home_receipt } from './mac_home_receipt.ts';
import { validate_mac_publication } from './mac_publication.ts';
import { validate_machine_compatibility } from './machine_compatibility.ts';
import type { MacHomeReceipt, MacHomeReceiptOptions } from './mac_home_receipt.ts';

export type PublicationReceipt = Omit<PublishedUpdate, 'proof_artifact_id' | 'mac'> & {
  readonly mac: PublishedMacUpdate;
  readonly mac_home?: MacHomeReceipt;
};
export interface PublicationReceiptOptions extends Partial<MacHomeReceiptOptions> {
  readonly source_root: string;
  readonly qualified_mac_artifact_zip: string;
  readonly qualified_mac_artifact_id: string;
  readonly machine_compatibility_linux_zip: string;
  readonly machine_compatibility_linux_artifact_id: string;
  readonly machine_compatibility_darwin_zip: string;
  readonly machine_compatibility_darwin_artifact_id: string;
  readonly linux_artifact_zip: string;
  readonly linux_build_artifact_zip: string;
  readonly mac_artifact_zip: string;
  readonly output_directory: string;
  readonly artifact_id: string;
  readonly linux_build_artifact_id: string;
  readonly mac_artifact_id: string;
  readonly mac_build_result: string;
  readonly linux_executor_artifact_zip?: string;
  readonly linux_executor_artifact_id?: string;
  readonly linux_executor_build_result?: string;
}
function record(value: unknown): Record<string, unknown> {
  if (!is_record(value)) throw new Error('Invalid publication evidence object');
  return value;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw new Error('Publication evidence requires a safe integer');
  return value;
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || value.length !== 64)
    throw new Error('Invalid publication SHA256');
  return value;
}
async function json_file(path: string): Promise<Record<string, unknown>> {
  return record(await publication_json_file(path));
}
/** The executor artifact uses the same source, byte and native proof gate as Python. */
export async function validate_linux_executor_publication(
  directory: string,
  requested: string,
  artifact_id: number,
  build_result: string,
  execution: ReleaseExecution,
): Promise<PublishedLinuxExecutorUpdate> {
  assert_release_execution(execution);
  if (build_result !== 'success' || !Number.isSafeInteger(artifact_id) || artifact_id < 1)
    throw new Error('Linux executor publication requires a successful native build');
  const value = await json_file(join(directory, 'linux-executor-publication.json'));
  const path = join(directory, 'panels-linux-executor.tar.gz');
  const info = await stat(path);
  if (
    !info.isFile() ||
    !Number.isSafeInteger(info.size) ||
    info.size < 1 ||
    info.size > MAX_MAC_RUNTIME_ARCHIVE_BYTES
  )
    throw new Error('Linux executor publication differs from its source or archive');
  const archive_sha256 = await sha256_file(path);
  const proof = is_record(value.proof) ? value.proof : null;
  if (
    !/^[0-9a-f]{40}$/.test(requested) ||
    requested.length !== 40 ||
    value.schema_version !== 1 ||
    typeof value.build_id !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.build_id) ||
    value.repeat_build_id !== value.build_id ||
    value.application_revision !== requested ||
    value.platform !== 'linux' ||
    value.architecture !== 'x86_64' ||
    value.role !== 'executor' ||
    value.archive_sha256 !== archive_sha256 ||
    value.archive_size !== info.size ||
    proof === null ||
    ['native_startup', 'relocated_archive', 'executor_cli'].some((key) => proof[key] !== 'passed')
  )
    throw new Error('Linux executor publication differs from its source or archive');
  if (execution.deadline === null)
    throw new Error('Linux executor publication requires a finite deadline');
  let inspected;
  try {
    inspected = await inspect_mac_archive(path, archive_sha256, info.size, {
      ...execution,
      deadline: execution.deadline,
      platform: 'linux',
    });
  } catch (error) {
    if (error instanceof MacArchiveInspectionUnsettled) {
      await error.settled;
      throw error.cause;
    }
    throw error;
  }
  if (
    !is_record(inspected.manifest) ||
    inspected.manifest.build_id !== value.build_id ||
    inspected.native_linux?.app_sha !== requested ||
    !inspected.native_linux.panels ||
    !inspected.entrypoint
  )
    throw new Error('Linux executor archive lacks its native source-bound runtime');
  assert_release_execution(execution);
  return { artifact_id, archive_sha256, archive_size: info.size };
}
export async function write_publication_receipt(
  options: PublicationReceiptOptions,
  publishing_run: PublicationSourceRun,
  qualified: { build_run: PublicationSourceRun; head: string; branch: string },
  execution: ReleaseExecution,
  github_token: string,
): Promise<PublicationReceipt> {
  const fence = () => assert_release_execution(execution);
  fence();
  require_publication_run(publishing_run);
  const { build_run } = qualified;
  if (execution.deadline === null || !Number.isFinite(execution.deadline))
    throw new Error('Receipt requires the original finite publication deadline');
  const signal = AbortSignal.any([
    execution.signal,
    AbortSignal.timeout(
      Math.max(0, Math.ceil((execution.deadline - performance.now() / 1000) * 1000)),
    ),
  ]);
  const artifact_id = integer(Number(publication_id(options.artifact_id, 'artifact ID'))),
    mac_artifact_id = integer(Number(publication_id(options.mac_artifact_id, 'Mac artifact ID')));
  const mac_home_options = mac_home_receipt_options({ ...options });
  publication_id(options.linux_build_artifact_id, 'Linux evidence artifact ID');
  const linux_executor_fields = [
    options.linux_executor_artifact_zip,
    options.linux_executor_artifact_id,
    options.linux_executor_build_result,
  ];
  const has_linux_executor = linux_executor_fields.some((value) => value !== undefined);
  if (has_linux_executor && linux_executor_fields.some((value) => value === undefined))
    throw new Error('Linux executor publication requires its complete artifact bundle');
  const linux_executor_artifact_id = has_linux_executor
    ? integer(
        Number(publication_id(options.linux_executor_artifact_id, 'Linux executor artifact ID')),
      )
    : null;
  if (has_linux_executor && options.linux_executor_build_result !== 'success')
    throw new Error('Linux executor publication requires a successful native build');
  if (!github_token) throw new Error('Artifact binding requires the current GitHub token');
  for (const path of [
    options.source_root,
    options.qualified_mac_artifact_zip,
    options.linux_artifact_zip,
    options.linux_build_artifact_zip,
    options.mac_artifact_zip,
    options.machine_compatibility_linux_zip,
    options.machine_compatibility_darwin_zip,
    options.output_directory,
    ...(has_linux_executor ? [options.linux_executor_artifact_zip!] : []),
  ])
    if (!isAbsolute(path) || path.includes('\0'))
      throw new Error('Publication paths must be absolute');
  const source = await realpath(options.source_root),
    output = options.output_directory;
  if (source !== (await realpath(fileURLToPath(new URL('../../../', import.meta.url)))))
    throw new Error('Publication compatibility policy must come from the published source');
  let owned = false;
  try {
    fence();
    await mkdir(output, { mode: 0o700 });
    owned = true;
    await require_clean_publication_source(source, publishing_run.source_sha, execution);
    const artifacts = [];
    for (const input of [
      { path: options.linux_artifact_zip, id: options.artifact_id, name: 'panels-app' },
      {
        path: options.linux_build_artifact_zip,
        id: options.linux_build_artifact_id,
        name: 'panels-publication-build',
      },
      {
        path: options.mac_artifact_zip,
        id: options.mac_artifact_id,
        name: 'panels-signed-mac-runtime',
      },
      {
        path: options.qualified_mac_artifact_zip,
        id: options.qualified_mac_artifact_id,
        name: 'panels-mac-runtime',
      },
      {
        path: options.machine_compatibility_linux_zip,
        id: options.machine_compatibility_linux_artifact_id,
        name: 'panels-machine-compatibility-linux',
      },
      {
        path: options.machine_compatibility_darwin_zip,
        id: options.machine_compatibility_darwin_artifact_id,
        name: 'panels-machine-compatibility-darwin',
      },
      ...(mac_home_options
        ? [
            {
              path: mac_home_options.mac_home_artifact_zip,
              id: mac_home_options.mac_home_artifact_id,
              name: 'panels-mac-home',
            },
            {
              path: mac_home_options.mac_home_build_artifact_zip,
              id: mac_home_options.mac_home_build_artifact_id,
              name: 'panels-mac-home-build',
            },
          ]
        : []),
      ...(has_linux_executor
        ? [
            {
              path: options.linux_executor_artifact_zip!,
              id: options.linux_executor_artifact_id!,
              name: 'panels-linux-executor',
            },
          ]
        : []),
    ]) {
      fence();
      const from_signer = input.name === 'panels-signed-mac-runtime';
      const producing_run = from_signer ? publishing_run : build_run;
      const response = await fetch(
        `https://api.github.com/repos/${publishing_run.repository}/actions/artifacts/${input.id}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: 'Bearer ' + github_token,
            'X-GitHub-Api-Version': '2022-11-28',
          },
          redirect: 'error',
          signal,
        },
      );
      if (!response.ok) {
        await response.body?.cancel().catch((error: unknown) => {
          console.warn('GitHub artifact metadata response cancel failed', error);
        });
        throw new Error(`GitHub artifact metadata is unavailable (HTTP ${response.status})`);
      }
      const metadata = record(JSON.parse(await response.text())),
        run = record(metadata.workflow_run),
        info = await stat(input.path),
        sha256 = await sha256_file(input.path);
      if (
        integer(metadata.id) !== Number(input.id) ||
        metadata.name !== input.name ||
        metadata.expired !== false ||
        integer(run.id) !== Number(producing_run.run_id) ||
        run.head_sha !== (from_signer ? publishing_run.source_sha : qualified.head) ||
        run.head_branch !== (from_signer ? 'main' : qualified.branch) ||
        integer(run.repository_id) !== integer(run.head_repository_id) ||
        !info.isFile() ||
        !Number.isSafeInteger(info.size) ||
        integer(metadata.size_in_bytes) !== info.size ||
        metadata.digest !== 'sha256:' + sha256
      )
        throw new Error('Artifact ZIP differs from trusted GitHub identity or bytes');
      artifacts.push({ ...input, sha256, metadata });
    }
    fence();
    const work = await mkdtemp(join(output, '.receipt-')),
      linux = join(work, 'linux'),
      mac_root = join(work, 'mac');
    await mkdir(linux, { mode: 0o700 });
    await mkdir(mac_root, { mode: 0o700 });
    const member = async (zip: string, name: string, destination: string) => {
      await with_zip_member(zip, name, (stream) =>
        pipeline(stream, createWriteStream(destination, { flags: 'wx', mode: 0o600 }), { signal }),
      );
      fence();
    };
    await member(options.linux_artifact_zip, APP_ARCHIVE_NAME, join(linux, APP_ARCHIVE_NAME));
    for (const name of ['linux-publication-build.json', 'package-licenses.json'])
      await member(options.linux_build_artifact_zip, name, join(linux, name));
    for (const name of [MAC_RUNTIME_ARCHIVE_NAME, 'mac-runtime-publication.json'])
      await member(options.mac_artifact_zip, name, join(mac_root, name));
    const build = await json_file(join(linux, 'linux-publication-build.json')),
      producer = record(build.source_run);
    if (integer(build.version) !== 1) throw new Error('Unsupported Linux publication evidence');
    for (const field of [
      'repository',
      'source_sha',
      'event',
      'ref',
      'workflow_path',
      'workflow_ref',
      'run_id',
      'run_attempt',
    ] as const)
      if (producer[field] !== build_run[field])
        throw new Error('Linux build differs from the current publication attempt');
    const manifest_value = record(build.manifest),
      identity = manifest_identity({ format: APP_FORMAT, ...manifest_value }, build_run.source_sha),
      runtime_contract = parse_optional_runtime_contract(manifest_value.runtime_contract);
    if (runtime_contract?.version !== 2)
      throw new Error('Receipt requires the Node runtime contract');
    const manifest = { ...identity, runtime_contract },
      frontier = [...migration_frontier(await read_migration_graph(source))].sort();
    if (
      build.schema_floor !== SUPPORTED_UPDATE_SCHEMA_FLOOR ||
      !isDeepStrictEqual(build.schema_frontier, frontier)
    )
      throw new Error('Publication schema evidence differs from the selected source');
    const admission = record(build.admission),
      seconds = admission.seconds;
    if (
      admission.status !== 'passed' ||
      typeof seconds !== 'number' ||
      !Number.isFinite(seconds) ||
      seconds < 0
    )
      throw new Error('Publication lacks successful sealed runtime admission');
    const archive = record(build.archive),
      licenses = record(build.licenses),
      archive_path = join(linux, APP_ARCHIVE_NAME),
      info = await stat(archive_path),
      archive_sha256 = digest(archive.sha256);
    if (
      archive.filename !== APP_ARCHIVE_NAME ||
      licenses.filename !== 'package-licenses.json' ||
      !Number.isSafeInteger(info.size) ||
      info.size <= 0 ||
      info.size > ARCHIVE_MAX_COMPRESSED_BYTES ||
      info.size !== integer(archive.size) ||
      (await sha256_file(archive_path)) !== archive_sha256
    )
      throw new Error('Publication archive bytes changed');
    const sealed = join(work, 'sealed'),
      extracted = await extract_app_archive(
        archive_path,
        sealed,
        archive_sha256,
        build_run.source_sha,
        execution.child_processes,
        undefined,
        execution,
      );
    const actual_manifest = await validate_app_manifest(join(sealed, 'manifest.json'), {
      expected_sha: build_run.source_sha,
      require_runtime: true,
    });
    if (
      !isDeepStrictEqual(actual_manifest, manifest) ||
      !isDeepStrictEqual(extracted, actual_manifest) ||
      (await sha256_file(join(sealed, RUNTIME_INVENTORY_PATH))) !==
        digest(build.runtime_inventory_sha256) ||
      build.runtime_inventory_sha256 !== runtime_contract.inventory_sha256
    )
      throw new Error('Actual sealed manifest or runtime inventory differs from build evidence');
    if ((await sha256_file(join(linux, 'package-licenses.json'))) !== digest(licenses.sha256))
      throw new Error('Publication license inventory bytes changed');
    const inventory = await json_file(join(linux, 'package-licenses.json'));
    if (
      integer(inventory.version) !== 1 ||
      !Array.isArray(inventory.packages) ||
      integer(licenses.package_count) !== inventory.packages.length ||
      !isDeepStrictEqual(licenses.missing_own_licenses, inventory.missing_own_licenses)
    )
      throw new Error('Publication license evidence differs from its inventory');
    const published_mac = await validate_mac_publication(
      mac_root,
      build_run,
      mac_artifact_id,
      options.mac_build_result,
      execution,
      true,
    );
    let published_linux_executor: PublishedLinuxExecutorUpdate | undefined;
    if (has_linux_executor) {
      const executor_root = join(work, 'linux-executor');
      await mkdir(executor_root, { mode: 0o700 });
      for (const name of ['panels-linux-executor.tar.gz', 'linux-executor-publication.json'])
        await member(options.linux_executor_artifact_zip!, name, join(executor_root, name));
      published_linux_executor = await validate_linux_executor_publication(
        executor_root,
        build_run.source_sha,
        linux_executor_artifact_id!,
        options.linux_executor_build_result!,
        execution,
      );
    }
    let mac_home: MacHomeReceipt | undefined;
    if (mac_home_options) {
      const home_work = join(work, 'mac-home');
      await mkdir(home_work, { mode: 0o700 });
      mac_home = await validate_mac_home_receipt(
        mac_home_options,
        build_run,
        home_work,
        execution,
        member,
      );
    }
    if (!published_linux_executor)
      throw new Error('Machine compatibility requires both platform archives');
    const original_mac_metadata = join(work, 'qualified-mac.json');
    const signing_proof_path = join(output, 'signing-proof.json');
    await member(
      options.qualified_mac_artifact_zip,
      'mac-runtime-publication.json',
      original_mac_metadata,
    );
    await member(options.mac_artifact_zip, 'signing-proof.json', signing_proof_path);
    const signing = await json_file(signing_proof_path);
    const original_mac = await json_file(original_mac_metadata);
    const signed_mac = await json_file(join(mac_root, 'mac-runtime-publication.json'));
    if (
      signing.qualified_archive_sha256 !== digest(original_mac.archive_sha256) ||
      signing.qualified_build_id !== digest(original_mac.build_id) ||
      signing.qualified_launcher_sha256 !== digest(original_mac.launcher_sha256) ||
      signing.signed_archive_sha256 !== published_mac.archive_sha256 ||
      signing.signed_build_id !== digest(signed_mac.build_id) ||
      signing.signed_launcher_sha256 !== digest(signed_mac.launcher_sha256) ||
      typeof signing.team !== 'string' ||
      !signing.team ||
      typeof signing.notarization_id !== 'string' ||
      !signing.notarization_id
    )
      throw new Error('The signature proof differs from the qualified or signed Mac package');
    const machine_build_ids: Record<string, string> = {};
    for (const [platform, zip, archive_digest, build_path] of [
      [
        'darwin',
        options.machine_compatibility_darwin_zip,
        digest(original_mac.archive_sha256),
        original_mac_metadata,
      ],
      [
        'linux',
        options.machine_compatibility_linux_zip,
        published_linux_executor.archive_sha256,
        join(work, 'linux-executor/linux-executor-publication.json'),
      ],
    ] as const) {
      const path = join(work, `machine-compatibility-${platform}.json`);
      await member(zip, `machine-compatibility-${platform}.json`, path);
      machine_build_ids[platform] = await validate_machine_compatibility(
        await publication_json_file(path),
        build_run,
        platform,
        archive_digest,
        await json_file(build_path),
      );
      replace_existing_json(
        join(output, `machine-compatibility-${platform}.json`),
        await json_file(path),
      );
    }
    const ios_review = await check_head_review(source, publishing_run.source_sha, execution);
    for (const artifact of artifacts)
      if ((await sha256_file(artifact.path)) !== artifact.sha256)
        throw new Error('Bound artifact ZIP changed during receipt validation');
    const parts = {
      server: {
        app_sha: actual_manifest.app_sha,
        artifact_digest: actual_manifest.artifact_digest,
      },
      screens: { sha256: await digest_app_source(join(sealed, 'web/dist')) },
      machines: {
        'darwin-arm64': {
          archive_sha256: published_mac.archive_sha256,
          build_id: digest(signed_mac.build_id),
        },
        ...(published_linux_executor
          ? {
              'linux-x86_64': {
                archive_sha256: published_linux_executor.archive_sha256,
                build_id: machine_build_ids.linux!,
              },
            }
          : {}),
      },
    };
    await remove_owned_tree(work);
    fence();
    const receipt: PublicationReceipt = {
      publication_run_id: integer(Number(publishing_run.run_id)),
      artifact_id,
      manifest: actual_manifest,
      parts,
      compatibility: CLIENT_COMPATIBILITY,
      archive_sha256,
      mac: published_mac,
      ...(mac_home ? { mac_home } : {}),
      ...(published_linux_executor ? { linux_executor: published_linux_executor } : {}),
      schema_floor: SUPPORTED_UPDATE_SCHEMA_FLOOR,
      expires_at: new Date(Date.now() + UPDATE_ARTIFACT_RETENTION_DAYS * 86_400_000).toISOString(),
    };
    replace_existing_json(join(output, 'publication-audit.json'), {
      publishing_run,
      build_run,
      qualified_pull_head: qualified.head,
      source_run: { ...publishing_run, source_sha: build_run.source_sha },
      artifacts: artifacts.map(({ metadata }) => metadata),
      ios_review,
    });
    fence();
    replace_existing_json(
      join(output, PUBLICATION_RECEIPT_NAME),
      receipt as unknown as Record<string, unknown>,
    );
    fence();
    return receipt;
  } catch (error) {
    if (owned) {
      try {
        await remove_owned_tree(output);
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'Receipt cleanup failed', { cause: error });
      }
    }
    throw error;
  }
}
