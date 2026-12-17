import type { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { is_record } from '../../../core/records.ts';
import type { Simctl, SimulatorDevice } from './contracts.ts';

export function mac_simctl(children: ChildProcesses): Simctl {
  return (...args) =>
    new Promise((resolve, reject) => {
      children.execFile(
        '/usr/bin/xcrun',
        ['simctl', ...args],
        { signal: AbortSignal.timeout(60_000) },
        (error, stdout) => (error ? reject(error) : resolve(stdout.toString().trim())),
      );
    });
}

export function device_id(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    throw new Error('Expected a simulator UDID');
  return value.toUpperCase();
}

// Only an unfiltered, well-formed listing can establish absence. Never select by name.
export async function inventory(simctl: Simctl): Promise<SimulatorDevice[]> {
  const result: unknown = JSON.parse(await simctl('list', 'devices', '--json'));
  if (!is_record(result) || !is_record(result.devices))
    throw new Error('Invalid simulator inventory');
  return Object.values(result.devices).flatMap((devices) => {
    if (!Array.isArray(devices)) throw new Error('Invalid simulator runtime');
    return devices.map((device) => ({
      udid: device_id(device.udid),
      state: device.state,
      isAvailable: device.isAvailable,
    }));
  });
}
