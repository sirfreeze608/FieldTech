import { buildAssetQrValue } from './qr';

export interface NDEFRecordData {
  recordType: string;
  mediaType?: string;
  id?: string;
  data?: DataView;
  encoding?: string;
  lang?: string;
}

export interface NDEFMessageData {
  records: ReadonlyArray<NDEFRecordData>;
}

export interface NDEFReadingEventData extends Event {
  serialNumber: string;
  message: NDEFMessageData;
}

export interface WebNDEFReader {
  onreading: ((event: NDEFReadingEventData) => void) | null;
  onreadingerror: ((event: Event) => void) | null;
  scan: (options?: { signal?: AbortSignal }) => Promise<void>;
  write: (
    message: string | { records: Array<{ recordType: string; data: string; mediaType?: string }> },
    options?: { overwrite?: boolean; signal?: AbortSignal }
  ) => Promise<void>;
}

declare global {
  interface Window {
    NDEFReader?: new () => WebNDEFReader;
  }
}

export function isWebNfcSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.NDEFReader === 'function';
}

export function isSecureNfcContext(): boolean {
  return typeof window !== 'undefined' && Boolean(window.isSecureContext);
}

export function normalizeNfcId(value: string): string {
  return value.trim().replace(/[:\-\s]/g, '').toLowerCase();
}

function decodeNdefRecordText(record: NDEFRecordData): string {
  if (!record.data || record.data.byteLength === 0) return '';

  try {
    const view = new DataView(
      record.data.buffer,
      record.data.byteOffset,
      record.data.byteLength
    );

    if (record.recordType === 'text') {
      // NDEF Text Record header: bit 7 = UTF-16 (1) or UTF-8 (0), bits 0..5 = lang code byte length
      const statusByte = view.getUint8(0);
      const isUtf16 = (statusByte & 0x80) !== 0;
      const langLength = statusByte & 0x3f;
      if (1 + langLength <= view.byteLength) {
        const textBytes = new Uint8Array(
          view.buffer,
          view.byteOffset + 1 + langLength,
          view.byteLength - 1 - langLength
        );
        const decoder = new TextDecoder(record.encoding || (isUtf16 ? 'utf-16be' : 'utf-8'));
        return decoder.decode(textBytes).trim();
      }
    }

    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const decoded = new TextDecoder(record.encoding || 'utf-8').decode(bytes).trim();
    // Filter out binary blobs with lots of control chars
    const cleaned = decoded.replace(/\0/g, '').trim();
    if (/[\x00-\x08\x0E-\x1F]/.test(cleaned)) {
      return '';
    }
    return cleaned;
  } catch {
    return '';
  }
}

export interface ExtractedNfcPayload {
  primary: string;
  candidates: string[];
  serialNumber: string;
  recordSummary: string;
}

export function extractNfcPayloads(event: NDEFReadingEventData): ExtractedNfcPayload {
  const serialNumber = (event.serialNumber || '').trim();
  const decodedRecords: string[] = [];

  if (event.message && Array.isArray(event.message.records)) {
    for (const record of event.message.records) {
      const value = decodeNdefRecordText(record);
      if (value && !decodedRecords.includes(value)) {
        decodedRecords.push(value);
      }
    }
  }

  const candidates: string[] = [...decodedRecords];
  if (serialNumber && !candidates.includes(serialNumber)) {
    candidates.push(serialNumber);
  }

  const primary = candidates[0] || serialNumber;
  const recordSummary =
    decodedRecords.length > 0
      ? decodedRecords.join(' · ')
      : serialNumber
      ? `UID ${serialNumber}`
      : 'Empty NFC tag';

  return {
    primary,
    candidates,
    serialNumber,
    recordSummary,
  };
}

export async function writeAssetNfcTag(asset: {
  id: string;
  assetTag?: string;
}): Promise<{ writtenPayload: string }> {
  if (!isWebNfcSupported() || !window.NDEFReader) {
    throw new Error('Web NFC is not supported on this device or browser.');
  }
  if (!isSecureNfcContext()) {
    throw new Error('NFC writing requires a secure HTTPS context.');
  }

  const uriPayload = buildAssetQrValue(asset.id);
  const ndef = new window.NDEFReader();
  const records: Array<{ recordType: string; data: string }> = [
    { recordType: 'url', data: uriPayload },
  ];
  if (asset.assetTag?.trim()) {
    records.push({ recordType: 'text', data: asset.assetTag.trim() });
  }

  await ndef.write({ records }, { overwrite: true });
  return { writtenPayload: uriPayload };
}
