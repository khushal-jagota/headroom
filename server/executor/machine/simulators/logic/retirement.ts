import type { SimulatorDevice } from '../contracts.ts';

export function simulator_action(devices: readonly SimulatorDevice[], udid: string) {
  const matches = devices.filter((device) => device.udid === udid);
  if (!matches.length) return 'absent';
  if (matches.length !== 1 || matches[0].isAvailable !== true) return 'wait';
  switch (matches[0].state) {
    case 'Booted':
      return 'shutdown';
    case 'Shutdown':
      return 'delete';
    default:
      return 'wait';
  }
}
