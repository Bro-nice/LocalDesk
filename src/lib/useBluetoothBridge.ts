import { useCallback, useEffect, useRef, useState } from 'react';

interface BluetoothRemoteGATTCharacteristicLike {
  readValue?: () => Promise<DataView>;
}

interface BluetoothRemoteGATTServiceLike {
  getCharacteristic: (uuid: string | number) => Promise<BluetoothRemoteGATTCharacteristicLike>;
}

interface BluetoothRemoteGATTServerLike {
  connected: boolean;
  connect: () => Promise<BluetoothRemoteGATTServerLike>;
  disconnect: () => void;
  getPrimaryService: (uuid: string | number) => Promise<BluetoothRemoteGATTServiceLike>;
}

interface BluetoothDeviceLike extends EventTarget {
  id: string;
  name?: string;
  gatt?: BluetoothRemoteGATTServerLike;
}

interface NavigatorBluetoothLike {
  getAvailability?: () => Promise<boolean>;
  requestDevice: (options: {
    acceptAllDevices?: boolean;
    optionalServices?: Array<string | number>;
  }) => Promise<BluetoothDeviceLike>;
}

export interface PairedBluetoothInfo {
  name: string;
  address?: string;
  connected: boolean;
  source: string;
}

export interface BluetoothConnectedDevice {
  id: string;
  name: string;
  batteryLevel?: number;
  source: 'web-bluetooth' | 'bt-pan';
}

export interface UseBluetoothBridgeOptions {
  autoPoll?: boolean;
}

export function useBluetoothBridge(
  bridgeOrigin: 'none' | 'server' | 'local-agent',
  options: UseBluetoothBridgeOptions = {}
) {
  const { autoPoll = true } = options;
  const [webBtSupported] = useState<boolean>(
    () => typeof navigator !== 'undefined' && 'bluetooth' in navigator
  );
  const [btAvailable, setBtAvailable] = useState<boolean>(false);
  const [btPanActive, setBtPanActive] = useState<boolean>(false);
  const [btPanUrls, setBtPanUrls] = useState<string[]>([]);
  const [pairedDevices, setPairedDevices] = useState<PairedBluetoothInfo[]>([]);
  const [connectedDevice, setConnectedDevice] = useState<BluetoothConnectedDevice | null>(null);
  const [btState, setBtState] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [btMessage, setBtMessage] = useState<string | null>(null);

  const gattDeviceRef = useRef<BluetoothDeviceLike | null>(null);

  const refreshBluetoothStatus = useCallback(async () => {
    try {
      const url =
        bridgeOrigin === 'local-agent'
          ? 'http://127.0.0.1:3845/bt-status'
          : '/api/bluetooth/status';
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok: boolean;
        btPanActive?: boolean;
        btPanUrls?: string[];
        pairedDevices?: PairedBluetoothInfo[];
      };
      setBtPanActive(Boolean(data.btPanActive));
      setBtPanUrls(Array.isArray(data.btPanUrls) ? data.btPanUrls : []);
      const list = Array.isArray(data.pairedDevices) ? data.pairedDevices : [];
      setPairedDevices(list);

      if (data.btPanActive || list.some((d) => d.connected)) {
        const active = list.find((d) => d.connected) || list[0];
        setConnectedDevice((prev) =>
          prev?.source === 'web-bluetooth'
            ? prev
            : {
                id: active?.address || 'bt-pan',
                name: active?.name || 'Bluetooth Phone Link',
                source: 'bt-pan',
              }
        );
        setBtState('connected');
      }
    } catch {
      // Ignore transient status poll errors
    }
  }, [bridgeOrigin]);

  useEffect(() => {
    const bt = (navigator as unknown as { bluetooth?: NavigatorBluetoothLike }).bluetooth;
    if (bt?.getAvailability) {
      bt.getAvailability()
        .then((avail) => setBtAvailable(Boolean(avail)))
        .catch(() => setBtAvailable(true));
    } else if (bt) {
      setBtAvailable(true);
    }

    if (!autoPoll) return;

    void refreshBluetoothStatus();
    const timer = window.setInterval(() => {
      void refreshBluetoothStatus();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [autoPoll, refreshBluetoothStatus]);

  const pairWebBluetooth = useCallback(async (): Promise<{
    ok: boolean;
    device?: BluetoothConnectedDevice;
    message: string;
  }> => {
    const bt = (navigator as unknown as { bluetooth?: NavigatorBluetoothLike }).bluetooth;
    if (!bt) {
      const msg =
        'Web Bluetooth is unavailable in this browser. Pair in phone Bluetooth settings + Bluetooth Tethering.';
      setBtMessage(msg);
      return { ok: false, message: msg };
    }

    setBtState('connecting');
    setBtMessage('Choose your device in the Bluetooth popup...');

    try {
      const device = await bt.requestDevice({
        acceptAllDevices: true,
        optionalServices: ['battery_service', 'device_information', 'generic_access'],
      });

      gattDeviceRef.current = device;
      const onDisconnect = () => {
        setConnectedDevice(null);
        setBtState('idle');
        setBtMessage('Bluetooth device disconnected.');
      };
      device.addEventListener('gattserverdisconnected', onDisconnect, { once: true });

      let batteryLevel: number | undefined;
      if (device.gatt) {
        try {
          const server = await device.gatt.connect();
          try {
            const battService = await server.getPrimaryService('battery_service');
            const battChar = await battService.getCharacteristic('battery_level');
            const view = await battChar.readValue?.();
            if (view && view.byteLength >= 1) {
              batteryLevel = view.getUint8(0);
            }
          } catch {
            // Optional GATT battery service not exposed by peer
          }
        } catch {
          // Some phones bond at OS level without exposing an active GATT server
        }
      }

      const info: BluetoothConnectedDevice = {
        id: device.id,
        name: device.name || 'Bluetooth Device',
        batteryLevel,
        source: 'web-bluetooth',
      };
      setConnectedDevice(info);
      setBtState('connected');
      const msg = `Bluetooth paired with ${info.name}${
        typeof batteryLevel === 'number' ? ` (${batteryLevel}% battery)` : ''
      }`;
      setBtMessage(msg);
      return { ok: true, device: info, message: msg };
    } catch (err) {
      const cancelled = err instanceof Error && /cancel/i.test(err.message);
      setBtState(btPanActive ? 'connected' : 'idle');
      const msg = cancelled
        ? 'Bluetooth selection cancelled.'
        : err instanceof Error
        ? err.message
        : 'Bluetooth connection failed.';
      setBtMessage(msg);
      return { ok: false, message: msg };
    }
  }, [btPanActive]);

  const disconnectBluetooth = useCallback(() => {
    try {
      if (gattDeviceRef.current?.gatt?.connected) {
        gattDeviceRef.current.gatt.disconnect();
      }
    } catch {
      // Ignore disconnect errors
    }
    gattDeviceRef.current = null;
    setConnectedDevice(null);
    setBtState('idle');
    setBtMessage(null);
  }, []);

  return {
    webBtSupported,
    btAvailable,
    btPanActive,
    btPanUrls,
    pairedDevices,
    connectedDevice,
    btState,
    btMessage,
    setBtMessage,
    refreshBluetoothStatus,
    pairWebBluetooth,
    disconnectBluetooth,
  };
}
