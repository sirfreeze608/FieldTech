import React, { useState, useRef, useEffect, useMemo } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  X,
  Wrench,
  MapPin,
  Download,
  Plus,
  ChevronRight,
  Edit2,
  Save,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Ticket as TicketIcon,
  Calendar,
  Camera,
  ImagePlus,
  ZoomIn,
  Clock,
  User as UserIcon,
  FileCheck2,
  Nfc,
} from 'lucide-react';
import { Asset, AssetStatus } from '../hooks/useAssets';
import { Ticket } from '../hooks/useTickets';
import { Site } from '../hooks/useSites';
import { useStore } from '../store/useStore';
import { db, doc, updateDoc, deleteDoc, addDoc, collection, Timestamp } from '../lib/firebase';
import { buildAssetQrValue } from '../lib/qr';
import {
  isWebNfcSupported,
  isSecureNfcContext,
  extractNfcPayloads,
  writeAssetNfcTag,
} from '../lib/nfc';
import { getTrade, TRADE_LIST, TRADES, TradeId } from '../lib/trades';
import { TradeIcon } from './TradeIcon';
import { handleFirestoreError, OperationType } from '../lib/error-handler';
import {
  compressImageFile,
  CompressedPhoto,
  formatBytes,
  MAX_REPAIR_PHOTOS,
  MAX_TOTAL_PHOTO_BYTES,
} from '../lib/image-compression';

interface AssetDetailsModalProps {
  asset: Asset;
  sites: Site[];
  tickets: Ticket[];
  onClose: () => void;
  onOpenTicket: (ticket: Ticket) => void;
}

export function AssetDetailsModal({
  asset,
  sites,
  tickets,
  onClose,
  onOpenTicket,
}: AssetDetailsModalProps) {
  const { user } = useStore();
  const qrContainerRef = useRef<HTMLDivElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const nfcAbortRef = useRef<AbortController | null>(null);

  const [currentAsset, setCurrentAsset] = useState<Asset>(asset);
  const [isEditing, setIsEditing] = useState(false);
  const [isCreatingTicket, setIsCreatingTicket] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nfcBusy, setNfcBusy] = useState<'pairing' | 'writing' | null>(null);
  const [nfcFeedbackError, setNfcFeedbackError] = useState<string | null>(null);
  const [lastLoggedTicket, setLastLoggedTicket] = useState<Ticket | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<{ src: string; caption?: string } | null>(null);

  // Repair Photo & Ticket Attachment state
  const [showRepairCapture, setShowRepairCapture] = useState(false);
  const [repairPhotos, setRepairPhotos] = useState<CompressedPhoto[]>([]);
  const [compressingPhotos, setCompressingPhotos] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  const [repairNote, setRepairNote] = useState('');
  const [repairTicketMode, setRepairTicketMode] = useState<'existing' | 'new'>('existing');
  const [selectedTicketId, setSelectedTicketId] = useState('');
  const [markOperational, setMarkOperational] = useState(false);
  const [markTicketResolved, setMarkTicketResolved] = useState(false);
  const [submittingRepair, setSubmittingRepair] = useState(false);

  const resolvedTrade = getTrade(currentAsset.trade);

  const [editForm, setEditForm] = useState({
    name: asset.name,
    type: asset.type,
    trade: (asset.trade || 'general') as TradeId,
    assetTag: asset.assetTag || '',
    qrCode: asset.qrCode || buildAssetQrValue(asset.id),
    nfcTagId: asset.nfcTagId || '',
    siteId: asset.siteId,
    locationId: asset.locationId || '',
    manufacturer: asset.manufacturer || '',
    model: asset.model || '',
    serialNumber: asset.serialNumber || '',
    nextServiceDue: asset.nextServiceDue || '',
    notes: asset.notes || '',
  });

  const [ticketForm, setTicketForm] = useState({
    title: `${asset.name} — Maintenance`,
    description: '',
    priority: 'medium' as Ticket['priority'],
    category: getTrade(asset.trade).categories[0],
    permitRequired: Boolean(getTrade(asset.trade).defaultPermit),
  });

  const [repairTicketForm, setRepairTicketForm] = useState({
    title: `${asset.name} — Repair & Service`,
    priority: 'medium' as Ticket['priority'],
    category: getTrade(asset.trade).categories[0],
    permitRequired: Boolean(getTrade(asset.trade).defaultPermit),
  });

  const relatedTickets = useMemo(
    () =>
      tickets.filter(
        (t) => t.assetId === currentAsset.id || t.id === currentAsset.linkedTicketId
      ),
    [tickets, currentAsset.id, currentAsset.linkedTicketId]
  );

  const otherOrgTickets = useMemo(() => {
    const relatedIds = new Set(relatedTickets.map((t) => t.id));
    return tickets
      .filter((t) => !relatedIds.has(t.id))
      .sort((a, b) => {
        const aActive = a.status === 'open' || a.status === 'in-progress' ? 1 : 0;
        const bActive = b.status === 'open' || b.status === 'in-progress' ? 1 : 0;
        return bActive - aActive;
      });
  }, [tickets, relatedTickets]);

  const allSelectableTickets = useMemo(
    () => [...relatedTickets, ...otherOrgTickets],
    [relatedTickets, otherOrgTickets]
  );

  useEffect(() => {
    setCurrentAsset(asset);
    const assetTrade = getTrade(asset.trade);
    setEditForm({
      name: asset.name,
      type: asset.type,
      trade: (asset.trade || 'general') as TradeId,
      assetTag: asset.assetTag || '',
      qrCode: asset.qrCode || buildAssetQrValue(asset.id),
      nfcTagId: asset.nfcTagId || '',
      siteId: asset.siteId,
      locationId: asset.locationId || '',
      manufacturer: asset.manufacturer || '',
      model: asset.model || '',
      serialNumber: asset.serialNumber || '',
      nextServiceDue: asset.nextServiceDue || '',
      notes: asset.notes || '',
    });
    setTicketForm({
      title: `${asset.name} — Maintenance`,
      description: '',
      priority: 'medium',
      category: assetTrade.categories[0],
      permitRequired: Boolean(assetTrade.defaultPermit),
    });
    setRepairTicketForm({
      title: `${asset.name} — Repair & Service`,
      priority: 'medium',
      category: assetTrade.categories[0],
      permitRequired: Boolean(assetTrade.defaultPermit),
    });
    setRepairPhotos([]);
    setRepairNote('');
    setRepairError(null);
    setNfcFeedbackError(null);
    setLastLoggedTicket(null);
    return () => {
      if (nfcAbortRef.current) {
        nfcAbortRef.current.abort();
        nfcAbortRef.current = null;
      }
    };
  }, [asset]);

  useEffect(() => {
    if (allSelectableTickets.length === 0) {
      setRepairTicketMode('new');
      setSelectedTicketId('');
    } else if (!selectedTicketId || !allSelectableTickets.some((t) => t.id === selectedTicketId)) {
      const preferred =
        relatedTickets.find((t) => t.status === 'open' || t.status === 'in-progress') ||
        relatedTickets[0] ||
        otherOrgTickets[0];
      if (preferred) {
        setSelectedTicketId(preferred.id);
        setRepairTicketMode('existing');
      }
    }
  }, [allSelectableTickets, relatedTickets, otherOrgTickets, selectedTicketId]);

  const isAdmin = user?.role === 'manager' || user?.role === 'dispatcher';
  const qrValue = currentAsset.qrCode || buildAssetQrValue(currentAsset.id);
  const siteName = sites.find((s) => s.id === currentAsset.siteId)?.name || currentAsset.siteId;
  const totalRepairBytes = repairPhotos.reduce((acc, p) => acc + p.bytes, 0);

  const handleStatusChange = async (newStatus: AssetStatus) => {
    try {
      await updateDoc(doc(db, 'assets', currentAsset.id), {
        status: newStatus,
        updatedAt: Timestamp.now(),
      });
      setCurrentAsset((prev) => ({ ...prev, status: newStatus }));
      setLastLoggedTicket(null);
      setFeedback(`Equipment status updated to ${newStatus.replace(/-/g, ' ')}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `assets/${currentAsset.id}`);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: editForm.name.trim(),
        type: editForm.type.trim(),
        trade: editForm.trade,
        assetTag: editForm.assetTag.trim(),
        qrCode: editForm.qrCode.trim() || buildAssetQrValue(currentAsset.id),
        nfcTagId: editForm.nfcTagId.trim() || null,
        siteId: editForm.siteId,
        locationId: editForm.locationId.trim(),
        manufacturer: editForm.manufacturer.trim(),
        model: editForm.model.trim(),
        serialNumber: editForm.serialNumber.trim(),
        nextServiceDue: editForm.nextServiceDue.trim() || null,
        notes: editForm.notes.trim(),
        updatedAt: Timestamp.now(),
      };
      await updateDoc(doc(db, 'assets', currentAsset.id), payload);
      setCurrentAsset((prev) => ({ ...prev, ...payload, nfcTagId: payload.nfcTagId || undefined }));
      setIsEditing(false);
      setLastLoggedTicket(null);
      setFeedback('Equipment specifications saved.');
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `assets/${currentAsset.id}`);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateMaintenanceTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    try {
      const tradeId = (currentAsset.trade || 'general') as TradeId;
      const ticketPayload = {
        title: ticketForm.title.trim(),
        description:
          ticketForm.description.trim() ||
          `Maintenance requested for ${currentAsset.name} (${currentAsset.assetTag || currentAsset.id}).`,
        priority: ticketForm.priority,
        status: 'open' as const,
        trade: tradeId,
        category: ticketForm.category,
        siteId: currentAsset.siteId,
        assetId: currentAsset.id,
        permitRequired: ticketForm.permitRequired,
        orgCode: user.orgCode,
        createdBy: user.uid,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      };
      const ticketRef = await addDoc(collection(db, 'tickets'), ticketPayload);
      await updateDoc(doc(db, 'assets', currentAsset.id), {
        linkedTicketId: ticketRef.id,
        status: currentAsset.status === 'operational' ? 'needs-service' : currentAsset.status,
        updatedAt: Timestamp.now(),
      });
      setIsCreatingTicket(false);
      onOpenTicket({ id: ticketRef.id, ...ticketPayload } as Ticket);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'tickets');
    } finally {
      setSaving(false);
    }
  };

  const handleRepairFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    e.target.value = '';
    setShowRepairCapture(true);
    setRepairError(null);
    setCompressingPhotos(true);

    try {
      const nextPhotos = [...repairPhotos];
      let runningBytes = nextPhotos.reduce((acc, p) => acc + p.bytes, 0);
      const warnings: string[] = [];

      for (const file of files) {
        if (nextPhotos.length >= MAX_REPAIR_PHOTOS) {
          warnings.push(`Maximum of ${MAX_REPAIR_PHOTOS} photos per log reached.`);
          break;
        }
        const compressed = await compressImageFile(file);
        if (runningBytes + compressed.bytes > MAX_TOTAL_PHOTO_BYTES) {
          warnings.push(
            `Skipped "${file.name}" to keep log within ${formatBytes(MAX_TOTAL_PHOTO_BYTES)} limit.`
          );
          continue;
        }
        nextPhotos.push(compressed);
        runningBytes += compressed.bytes;
      }

      setRepairPhotos(nextPhotos);
      if (warnings.length > 0) {
        setRepairError(warnings[0]);
      }
    } catch (err) {
      setRepairError(err instanceof Error ? err.message : 'Unable to process selected photo.');
    } finally {
      setCompressingPhotos(false);
    }
  };

  const handleRemoveRepairPhoto = (photoId: string) => {
    setRepairPhotos((prev) => prev.filter((p) => p.id !== photoId));
    setRepairError(null);
  };

  const handleSubmitRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (repairPhotos.length === 0 && !repairNote.trim()) {
      setRepairError('Capture at least one photo or enter a repair note before saving.');
      return;
    }
    if (repairTicketMode === 'existing' && !selectedTicketId) {
      setRepairError('Select an existing ticket or switch to New Maintenance Ticket.');
      return;
    }
    if (repairTicketMode === 'new' && !repairTicketForm.title.trim()) {
      setRepairError('Enter a title for the new maintenance ticket.');
      return;
    }

    setSubmittingRepair(true);
    setRepairError(null);

    const finalNote =
      repairNote.trim() ||
      `Attached ${repairPhotos.length} repair photo${repairPhotos.length === 1 ? '' : 's'} for ${currentAsset.name}.`;

    try {
      let targetTicket: Ticket | null = null;
      const nowTs = Timestamp.now();

      if (repairTicketMode === 'new') {
        const tradeId = (currentAsset.trade || 'general') as TradeId;
        const nextTicketStatus = markTicketResolved ? ('resolved' as const) : ('open' as const);
        const ticketPayload = {
          title: repairTicketForm.title.trim(),
          description: finalNote,
          priority: repairTicketForm.priority,
          status: nextTicketStatus,
          trade: tradeId,
          category: repairTicketForm.category,
          siteId: currentAsset.siteId,
          assetId: currentAsset.id,
          permitRequired: repairTicketForm.permitRequired,
          orgCode: user.orgCode,
          createdBy: user.uid,
          createdAt: nowTs,
          updatedAt: nowTs,
        };
        try {
          const ticketRef = await addDoc(collection(db, 'tickets'), ticketPayload);
          targetTicket = { id: ticketRef.id, ...ticketPayload } as Ticket;
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, 'tickets');
          return;
        }
      } else {
        const existing = allSelectableTickets.find((t) => t.id === selectedTicketId);
        if (!existing) {
          setRepairError('Selected maintenance ticket is no longer available.');
          setSubmittingRepair(false);
          return;
        }
        const ticketUpdate: Record<string, unknown> = { updatedAt: nowTs };
        if (markTicketResolved && existing.status !== 'resolved' && existing.status !== 'closed') {
          ticketUpdate.status = 'resolved';
        }
        try {
          await updateDoc(doc(db, 'tickets', existing.id), ticketUpdate);
          targetTicket = {
            ...existing,
            status: (ticketUpdate.status as Ticket['status']) || existing.status,
          };
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `tickets/${existing.id}`);
          return;
        }
      }

      if (!targetTicket) return;

      try {
        await addDoc(collection(db, 'workLogs'), {
          ticketId: targetTicket.id,
          assetId: currentAsset.id,
          orgCode: user.orgCode,
          technicianId: user.uid,
          comment: finalNote,
          photoUrl: repairPhotos.length === 1 ? repairPhotos[0].dataUrl : null,
          photoUrls: repairPhotos.map((p) => p.dataUrl),
          createdAt: nowTs,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'workLogs');
        return;
      }

      const nextAssetStatus: AssetStatus = markOperational
        ? 'operational'
        : repairTicketMode === 'new' && !markTicketResolved && currentAsset.status === 'operational'
        ? 'needs-service'
        : currentAsset.status;

      const servicedIso = new Date().toISOString();
      const servicedByName = user.displayName || user.email || 'Technician';
      const assetUpdate = {
        status: nextAssetStatus,
        linkedTicketId: targetTicket.id,
        lastServicedAt: servicedIso,
        lastServicedBy: servicedByName,
        lastRepairNote: finalNote.slice(0, 1000),
        lastRepairPhotoUrl: repairPhotos[0]?.dataUrl ?? currentAsset.lastRepairPhotoUrl ?? null,
        updatedAt: nowTs,
      };

      try {
        await updateDoc(doc(db, 'assets', currentAsset.id), assetUpdate);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `assets/${currentAsset.id}`);
        return;
      }

      setCurrentAsset((prev) => ({
        ...prev,
        ...assetUpdate,
      }));
      setRepairPhotos([]);
      setRepairNote('');
      setMarkOperational(false);
      setMarkTicketResolved(false);
      setShowRepairCapture(false);
      setLastLoggedTicket(targetTicket);
      setFeedback(
        `Attached ${repairPhotos.length > 0 ? `${repairPhotos.length} photo${repairPhotos.length === 1 ? '' : 's'} and ` : ''}repair record to "${targetTicket.title}".`
      );
    } finally {
      setSubmittingRepair(false);
    }
  };

  const handleDeleteAsset = async () => {
    try {
      await deleteDoc(doc(db, 'assets', currentAsset.id));
      onClose();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `assets/${currentAsset.id}`);
    }
  };

  const handleDownloadQrSvg = () => {
    const svgEl = qrContainerRef.current?.querySelector('svg');
    if (!svgEl) return;
    const serializer = new XMLSerializer();
    const svgString = serializer.serializeToString(svgEl);
    const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${currentAsset.assetTag || currentAsset.name.replace(/\s+/g, '_')}_QR.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handlePairNfcTag = async () => {
    setNfcFeedbackError(null);
    if (nfcBusy === 'pairing') {
      nfcAbortRef.current?.abort();
      nfcAbortRef.current = null;
      setNfcBusy(null);
      return;
    }
    if (!isWebNfcSupported() || !window.NDEFReader) {
      setNfcFeedbackError('Web NFC tap-to-pair requires Chrome on Android over HTTPS. You can enter an NFC UID manually via Edit Equipment.');
      return;
    }
    if (!isSecureNfcContext()) {
      setNfcFeedbackError('NFC scanning requires a secure HTTPS connection.');
      return;
    }

    const controller = new AbortController();
    nfcAbortRef.current = controller;
    setNfcBusy('pairing');

    try {
      const ndef = new window.NDEFReader();
      ndef.onreading = async (event) => {
        const extracted = extractNfcPayloads(event);
        const tagValue = (extracted.serialNumber || extracted.primary).slice(0, 128);
        controller.abort();
        nfcAbortRef.current = null;
        setNfcBusy(null);

        if (!tagValue) {
          setNfcFeedbackError('Empty NFC tag detected with no UID or NDEF text.');
          return;
        }

        try {
          await updateDoc(doc(db, 'assets', currentAsset.id), {
            nfcTagId: tagValue,
            updatedAt: Timestamp.now(),
          });
          setCurrentAsset((prev) => ({ ...prev, nfcTagId: tagValue }));
          setEditForm((prev) => ({ ...prev, nfcTagId: tagValue }));
          setFeedback(`Paired NFC tag (${tagValue}) to ${currentAsset.name}.`);
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `assets/${currentAsset.id}`);
        }
      };
      ndef.onreadingerror = () => {
        setNfcFeedbackError('Unable to read NFC tag. Hold the phone steady against the tag.');
      };
      await ndef.scan({ signal: controller.signal });
    } catch (err) {
      if (!controller.signal.aborted) {
        setNfcFeedbackError(err instanceof Error ? err.message : 'Unable to start NFC pairing.');
        setNfcBusy(null);
      }
    }
  };

  const handleWriteNfcTag = async () => {
    setNfcFeedbackError(null);
    setNfcBusy('writing');
    try {
      const { writtenPayload } = await writeAssetNfcTag({
        id: currentAsset.id,
        assetTag: currentAsset.assetTag,
      });
      setFeedback(`Wrote "${writtenPayload}" to NFC tag.`);
    } catch (err) {
      setNfcFeedbackError(err instanceof Error ? err.message : 'Failed to write NFC tag.');
    } finally {
      setNfcBusy(null);
    }
  };

  const formattedLastServiced = currentAsset.lastServicedAt
    ? new Date(currentAsset.lastServicedAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="fixed inset-0 z-[2200] flex items-center justify-center bg-black/60 p-4 backdrop-blur-md">
      <div className="w-full max-w-2xl rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <header className="flex items-start justify-between gap-4 p-6 border-b border-neutral-100 dark:border-neutral-800">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 mb-1">
              <span className="inline-flex items-center gap-1 font-bold text-neutral-800 dark:text-neutral-200">
                <TradeIcon trade={resolvedTrade.id} className="h-3.5 w-3.5" />
                {resolvedTrade.label}
              </span>
              <span aria-hidden="true">·</span>
              <span>{currentAsset.type}</span>
              {currentAsset.assetTag && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums font-bold text-neutral-700 dark:text-neutral-300">
                    {currentAsset.assetTag}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-xl font-bold text-neutral-900 dark:text-white truncate">
              {currentAsset.name}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isAdmin && !isEditing && (
              <button
                type="button"
                onClick={() => setIsEditing(true)}
                className="p-2 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700"
                title="Edit Equipment"
              >
                <Edit2 className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 hover:text-neutral-900 dark:hover:text-white"
              aria-label="Close equipment dossier"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {feedback && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900/50 px-4 py-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              <span className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{feedback}</span>
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {lastLoggedTicket && (
                  <button
                    type="button"
                    onClick={() => onOpenTicket(lastLoggedTicket)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-700 dark:bg-emerald-500 text-white dark:text-neutral-950 text-[11px] font-bold hover:opacity-90"
                  >
                    Open Ticket
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setFeedback(null);
                    setLastLoggedTicket(null);
                  }}
                  className="text-emerald-600 dark:text-emerald-400 p-1"
                  aria-label="Dismiss message"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {isEditing ? (
            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Equipment Name</label>
                  <input
                    required
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Equipment Type</label>
                  <input
                    required
                    value={editForm.type}
                    onChange={(e) => setEditForm({ ...editForm, type: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Trade</label>
                  <select
                    value={editForm.trade}
                    onChange={(e) => setEditForm({ ...editForm, trade: e.target.value as TradeId })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  >
                    {TRADE_LIST.map((t) => (
                      <option key={t.id} value={t.id}>{t.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Site</label>
                  <select
                    required
                    value={editForm.siteId}
                    onChange={(e) => setEditForm({ ...editForm, siteId: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  >
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Asset Tag</label>
                  <input
                    value={editForm.assetTag}
                    onChange={(e) => setEditForm({ ...editForm, assetTag: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm font-mono dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Zone / Room</label>
                  <input
                    value={editForm.locationId}
                    onChange={(e) => setEditForm({ ...editForm, locationId: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Manufacturer</label>
                  <input
                    value={editForm.manufacturer}
                    onChange={(e) => setEditForm({ ...editForm, manufacturer: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Model / Serial</label>
                  <input
                    value={editForm.serialNumber}
                    onChange={(e) => setEditForm({ ...editForm, serialNumber: e.target.value })}
                    placeholder="Serial number"
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm font-mono dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">QR Code Value</label>
                  <input
                    value={editForm.qrCode}
                    onChange={(e) => setEditForm({ ...editForm, qrCode: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-xs font-mono dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">NFC Tag UID / ID</label>
                  <input
                    value={editForm.nfcTagId}
                    onChange={(e) => setEditForm({ ...editForm, nfcTagId: e.target.value })}
                    placeholder="e.g. 04:A1:3F:92:1B:6D:80"
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-xs font-mono dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Next Service Due</label>
                  <input
                    type="date"
                    value={editForm.nextServiceDue}
                    onChange={(e) => setEditForm({ ...editForm, nextServiceDue: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Technical Notes</label>
                <textarea
                  rows={2}
                  value={editForm.notes}
                  onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-800 px-3 py-2 text-sm dark:text-white"
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="flex-1 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 py-2.5 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {saving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Status Selector */}
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">Operational Condition</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      { id: 'operational', label: 'Operational', active: 'bg-emerald-600 text-white border-emerald-600' },
                      { id: 'needs-service', label: 'Needs Service', active: 'bg-amber-600 text-white border-amber-600' },
                      { id: 'out-of-service', label: 'Out of Service', active: 'bg-red-600 text-white border-red-600' },
                      { id: 'retired', label: 'Retired', active: 'bg-neutral-700 text-white border-neutral-700' },
                    ] as const
                  ).map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => void handleStatusChange(st.id)}
                      className={`py-2 px-3 rounded-xl text-xs font-bold border transition-colors ${
                        currentAsset.status === st.id
                          ? st.active
                          : 'bg-white dark:bg-neutral-900 border-neutral-200 dark:border-neutral-800 text-neutral-600 dark:text-neutral-300 hover:border-neutral-400'
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Equipment Specs & QR Label Split */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
                <div className="md:col-span-7 space-y-4">
                  <div className="grid grid-cols-2 gap-4 text-xs">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Site</p>
                      <p className="font-semibold text-neutral-900 dark:text-white mt-0.5 flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 text-neutral-400" />
                        {siteName}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Zone / Location</p>
                      <p className="font-semibold text-neutral-900 dark:text-white mt-0.5">
                        {currentAsset.locationId || 'Unassigned Zone'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Manufacturer</p>
                      <p className="font-semibold text-neutral-900 dark:text-white mt-0.5">
                        {currentAsset.manufacturer || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Model</p>
                      <p className="font-semibold text-neutral-900 dark:text-white mt-0.5">
                        {currentAsset.model || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Serial Number</p>
                      <p className="font-mono font-semibold text-neutral-900 dark:text-white mt-0.5">
                        {currentAsset.serialNumber || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Next Service Due</p>
                      <p className="font-mono tabular-nums font-semibold text-neutral-900 dark:text-white mt-0.5 flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5 text-neutral-400" />
                        {currentAsset.nextServiceDue || 'Not scheduled'}
                      </p>
                    </div>
                    <div className="col-span-2">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Paired NFC Tag</p>
                      <p className="font-mono font-semibold text-neutral-900 dark:text-white mt-0.5 flex items-center gap-1.5 break-all">
                        <Nfc className="h-3.5 w-3.5 text-neutral-400 shrink-0" />
                        {currentAsset.nfcTagId || 'Not paired yet'}
                      </p>
                    </div>
                  </div>

                  {currentAsset.notes && (
                    <div className="pt-3 border-t border-neutral-100 dark:border-neutral-800">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">Field Notes</p>
                      <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
                        {currentAsset.notes}
                      </p>
                    </div>
                  )}
                </div>

                {/* Printable / Downloadable QR & NFC Equipment Tag */}
                <div className="md:col-span-5 flex flex-col items-center p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200 dark:border-neutral-700 text-center space-y-2.5">
                  <div ref={qrContainerRef} className="p-3 bg-white rounded-2xl border border-neutral-200">
                    <QRCodeSVG value={qrValue} size={132} level="H" fgColor="#171717" />
                  </div>
                  <p className="text-[10px] font-mono text-neutral-500 dark:text-neutral-400 break-all">
                    {qrValue}
                  </p>
                  <button
                    type="button"
                    onClick={handleDownloadQrSvg}
                    className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-bold active:scale-95"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download QR Tag
                  </button>
                  <div className="w-full grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handlePairNfcTag()}
                      className={`min-h-[38px] flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-colors ${
                        nfcBusy === 'pairing'
                          ? 'bg-blue-600 text-white border-blue-600 animate-pulse'
                          : 'bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 border-neutral-200 dark:border-neutral-700 hover:border-neutral-400'
                      }`}
                    >
                      <Nfc className="h-3.5 w-3.5 shrink-0" />
                      {nfcBusy === 'pairing' ? 'Tap NFC...' : 'Pair NFC'}
                    </button>
                    <button
                      type="button"
                      disabled={nfcBusy === 'writing'}
                      onClick={() => void handleWriteNfcTag()}
                      className="min-h-[38px] flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-700 dark:text-neutral-200 hover:border-neutral-400 disabled:opacity-50"
                    >
                      <Nfc className="h-3.5 w-3.5 shrink-0" />
                      {nfcBusy === 'writing' ? 'Writing...' : 'Write NFC'}
                    </button>
                  </div>
                  {nfcFeedbackError && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300 leading-snug text-left w-full">
                      {nfcFeedbackError}
                    </p>
                  )}
                </div>
              </div>

              {/* Latest Service & Repair Snapshot */}
              {(currentAsset.lastServicedAt ||
                currentAsset.lastRepairNote ||
                currentAsset.lastRepairPhotoUrl) && (
                <div className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 flex items-center gap-1.5">
                      <FileCheck2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      Latest Service &amp; Repair Record
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-500 dark:text-neutral-400 tabular-nums">
                      {currentAsset.lastServicedBy && (
                        <span className="inline-flex items-center gap-1 font-semibold text-neutral-700 dark:text-neutral-300">
                          <UserIcon className="h-3 w-3" />
                          {currentAsset.lastServicedBy}
                        </span>
                      )}
                      {currentAsset.lastServicedBy && formattedLastServiced && (
                        <span aria-hidden="true">·</span>
                      )}
                      {formattedLastServiced && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {formattedLastServiced}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-start gap-3">
                    {currentAsset.lastRepairPhotoUrl && (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxPhoto({
                            src: currentAsset.lastRepairPhotoUrl!,
                            caption: currentAsset.lastRepairNote || `${currentAsset.name} service photo`,
                          })
                        }
                        className="group relative h-20 w-20 rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-700 shrink-0 bg-neutral-200 dark:bg-neutral-800"
                        title="View repair photo"
                      >
                        <img
                          src={currentAsset.lastRepairPhotoUrl}
                          alt="Latest repair evidence"
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors flex items-center justify-center">
                          <ZoomIn className="h-4 w-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
                        </span>
                      </button>
                    )}
                    <p className="text-xs text-neutral-700 dark:text-neutral-200 leading-relaxed flex-1">
                      {currentAsset.lastRepairNote || 'Repair photo logged on equipment service record.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Repair Photos & Ticket Attachment Section */}
              <div className="pt-4 border-t border-neutral-100 dark:border-neutral-800 space-y-3">
                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  multiple
                  className="hidden"
                  onChange={handleRepairFilesChange}
                />
                <input
                  ref={galleryInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={handleRepairFilesChange}
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 flex items-center gap-1.5">
                      <Camera className="h-3.5 w-3.5" />
                      Repair Photos &amp; Service Log
                    </h3>
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5">
                      Snap repaired equipment and attach directly to a maintenance ticket work log.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      disabled={compressingPhotos}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-bold shadow-sm hover:opacity-90 active:scale-95 disabled:opacity-50"
                    >
                      <Camera className="h-4 w-4" />
                      Take Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      disabled={compressingPhotos}
                      className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-200 text-xs font-bold hover:border-neutral-400 active:scale-95 disabled:opacity-50"
                    >
                      <ImagePlus className="h-4 w-4" />
                      Choose Photos
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowRepairCapture((prev) => !prev)}
                      className="min-h-[44px] px-3 py-2 rounded-xl text-xs font-bold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/30"
                    >
                      {showRepairCapture ? 'Hide Form' : 'Log Repair'}
                    </button>
                  </div>
                </div>

                {showRepairCapture && (
                  <form
                    onSubmit={handleSubmitRepair}
                    className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200 dark:border-neutral-700 space-y-4"
                  >
                    {repairError && (
                      <div className="flex items-start gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/50 px-3 py-2.5 text-xs font-semibold text-red-700 dark:text-red-300">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{repairError}</span>
                      </div>
                    )}

                    {/* Photo Thumbnails & Budget Meter */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500 dark:text-neutral-400 tabular-nums">
                        <span>
                          {compressingPhotos
                            ? 'Compressing photos...'
                            : `Attached Photos (${repairPhotos.length}/${MAX_REPAIR_PHOTOS})`}
                        </span>
                        <span>
                          {formatBytes(totalRepairBytes)} / {formatBytes(MAX_TOTAL_PHOTO_BYTES)}
                        </span>
                      </div>

                      {repairPhotos.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-neutral-300 dark:border-neutral-700 bg-white/60 dark:bg-neutral-900/50 p-4 text-center text-xs text-neutral-500 dark:text-neutral-400">
                          Tap <span className="font-bold text-neutral-800 dark:text-neutral-200">Take Photo</span> on mobile or{' '}
                          <span className="font-bold text-neutral-800 dark:text-neutral-200">Choose Photos</span> to attach up to {MAX_REPAIR_PHOTOS} repair images.
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
                          {repairPhotos.map((photo, index) => (
                            <div
                              key={photo.id}
                              className="group relative aspect-square rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-700 bg-neutral-200 dark:bg-neutral-900"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxPhoto({
                                    src: photo.dataUrl,
                                    caption: `${photo.name} (${formatBytes(photo.bytes)})`,
                                  })
                                }
                                className="h-full w-full block"
                                title={`Preview photo ${index + 1}`}
                              >
                                <img
                                  src={photo.dataUrl}
                                  alt={`Repair photo ${index + 1}`}
                                  className="h-full w-full object-cover"
                                />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveRepairPhoto(photo.id)}
                                className="absolute top-1 right-1 h-6 w-6 rounded-full bg-black/70 text-white flex items-center justify-center hover:bg-red-600 transition-colors"
                                aria-label={`Remove photo ${index + 1}`}
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                              <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/65 text-[10px] font-mono text-white tabular-nums">
                                {formatBytes(photo.bytes)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Ticket Destination Mode */}
                    <div className="space-y-2.5">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                        Maintenance Ticket Destination
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={allSelectableTickets.length === 0}
                          onClick={() => setRepairTicketMode('existing')}
                          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-colors disabled:opacity-40 ${
                            repairTicketMode === 'existing'
                              ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 border-neutral-900 dark:border-white'
                              : 'bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700'
                          }`}
                        >
                          Existing Ticket ({allSelectableTickets.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setRepairTicketMode('new')}
                          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-colors ${
                            repairTicketMode === 'new'
                              ? 'bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 border-neutral-900 dark:border-white'
                              : 'bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-300 border-neutral-200 dark:border-neutral-700'
                          }`}
                        >
                          + New Ticket
                        </button>
                      </div>

                      {repairTicketMode === 'existing' && allSelectableTickets.length > 0 ? (
                        <select
                          value={selectedTicketId}
                          onChange={(e) => setSelectedTicketId(e.target.value)}
                          className="w-full min-h-[44px] rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs font-semibold text-neutral-900 dark:text-white"
                        >
                          {relatedTickets.length > 0 && (
                            <optgroup label="Linked to this equipment">
                              {relatedTickets.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.title} ({t.status} · {t.priority})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {otherOrgTickets.length > 0 && (
                            <optgroup label="Other organization tickets">
                              {otherOrgTickets.map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.title} ({t.status} · {t.priority})
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      ) : (
                        <div className="space-y-2.5 pt-1">
                          <input
                            required={repairTicketMode === 'new'}
                            value={repairTicketForm.title}
                            onChange={(e) =>
                              setRepairTicketForm({ ...repairTicketForm, title: e.target.value })
                            }
                            placeholder="New maintenance ticket title"
                            className="w-full min-h-[42px] rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-white"
                          />
                          <div className="grid grid-cols-2 gap-2.5">
                            <select
                              value={repairTicketForm.category}
                              onChange={(e) =>
                                setRepairTicketForm({ ...repairTicketForm, category: e.target.value })
                              }
                              className="min-h-[40px] rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs text-neutral-900 dark:text-white"
                            >
                              {TRADES[resolvedTrade.id].categories.map((cat) => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                            <select
                              value={repairTicketForm.priority}
                              onChange={(e) =>
                                setRepairTicketForm({
                                  ...repairTicketForm,
                                  priority: e.target.value as Ticket['priority'],
                                })
                              }
                              className="min-h-[40px] rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs text-neutral-900 dark:text-white"
                            >
                              <option value="low">Low Priority</option>
                              <option value="medium">Medium Priority</option>
                              <option value="high">High Priority</option>
                              <option value="critical">Critical Priority</option>
                            </select>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Repair Work Summary */}
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-neutral-500 dark:text-neutral-400 mb-1">
                        Repair Note
                      </label>
                      <textarea
                        rows={2}
                        value={repairNote}
                        onChange={(e) => setRepairNote(e.target.value)}
                        placeholder="Describe parts replaced, calibration readings, or repair verification..."
                        className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm text-neutral-900 dark:text-white"
                      />
                    </div>

                    {/* Optional Status Updates */}
                    <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-neutral-700 dark:text-neutral-200 cursor-pointer min-h-[36px]">
                        <input
                          type="checkbox"
                          checked={markOperational}
                          onChange={(e) => setMarkOperational(e.target.checked)}
                          className="h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        Mark equipment Operational
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-neutral-700 dark:text-neutral-200 cursor-pointer min-h-[36px]">
                        <input
                          type="checkbox"
                          checked={markTicketResolved}
                          onChange={(e) => setMarkTicketResolved(e.target.checked)}
                          className="h-4 w-4 rounded border-neutral-300 text-emerald-600 focus:ring-emerald-500"
                        />
                        {repairTicketMode === 'new'
                          ? 'Mark new ticket Resolved'
                          : 'Mark selected ticket Resolved'}
                      </label>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        submittingRepair ||
                        compressingPhotos ||
                        (repairPhotos.length === 0 && !repairNote.trim())
                      }
                      className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-bold shadow-sm hover:opacity-90 active:scale-[0.99] disabled:opacity-50"
                    >
                      {submittingRepair
                        ? 'Uploading Repair Record...'
                        : 'Attach Repair to Ticket & Asset'}
                    </button>
                  </form>
                )}
              </div>

              {/* Linked Maintenance Tickets */}
              <div className="pt-4 border-t border-neutral-100 dark:border-neutral-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                    <TicketIcon className="h-3.5 w-3.5" />
                    Maintenance Work Orders ({relatedTickets.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setIsCreatingTicket(!isCreatingTicket)}
                    className="flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {isCreatingTicket ? 'Cancel' : 'Create Maintenance Ticket'}
                  </button>
                </div>

                {isCreatingTicket && (
                  <form
                    onSubmit={handleCreateMaintenanceTicket}
                    className="p-4 rounded-2xl bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200 dark:border-neutral-700 space-y-3"
                  >
                    <input
                      required
                      value={ticketForm.title}
                      onChange={(e) => setTicketForm({ ...ticketForm, title: e.target.value })}
                      placeholder="Maintenance ticket title"
                      className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm dark:text-white"
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={ticketForm.category}
                        onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })}
                        className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs dark:text-white"
                      >
                        {TRADES[resolvedTrade.id].categories.map((cat) => (
                          <option key={cat} value={cat}>{cat}</option>
                        ))}
                      </select>
                      <select
                        value={ticketForm.priority}
                        onChange={(e) => setTicketForm({ ...ticketForm, priority: e.target.value as Ticket['priority'] })}
                        className="rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-xs dark:text-white"
                      >
                        <option value="low">Low Priority</option>
                        <option value="medium">Medium Priority</option>
                        <option value="high">High Priority</option>
                        <option value="critical">Critical Priority</option>
                      </select>
                    </div>
                    <textarea
                      rows={2}
                      value={ticketForm.description}
                      onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })}
                      placeholder="Describe issue, fault codes, or inspection findings..."
                      className="w-full rounded-xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 px-3 py-2 text-sm dark:text-white"
                    />
                    <button
                      type="submit"
                      disabled={saving}
                      className="w-full py-2.5 rounded-xl bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-xs font-bold disabled:opacity-50"
                    >
                      {saving ? 'Creating Work Order...' : 'Open Maintenance Ticket'}
                    </button>
                  </form>
                )}

                {relatedTickets.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-neutral-200 dark:border-neutral-800 p-6 text-center text-xs text-neutral-400">
                    No maintenance work orders linked to this equipment yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {relatedTickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onOpenTicket(t)}
                        className="w-full text-left p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-800 hover:border-neutral-400 dark:hover:border-neutral-600 transition-colors flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[11px] font-semibold">
                            <span
                              className={`uppercase ${
                                t.priority === 'critical'
                                  ? 'text-red-600'
                                  : t.priority === 'high'
                                  ? 'text-orange-600'
                                  : 'text-blue-600'
                              }`}
                            >
                              {t.priority}
                            </span>
                            <span aria-hidden="true" className="text-neutral-300">·</span>
                            <span className="capitalize text-neutral-500 dark:text-neutral-400">{t.status}</span>
                            <span aria-hidden="true" className="text-neutral-300">·</span>
                            <span className="text-neutral-500 dark:text-neutral-400">{t.category}</span>
                          </div>
                          <p className="text-sm font-bold text-neutral-900 dark:text-white truncate mt-0.5">
                            {t.title}
                          </p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-neutral-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {isAdmin && (
                <div className="pt-4 border-t border-neutral-100 dark:border-neutral-800 flex items-center justify-between">
                  <span className="text-xs text-neutral-400 flex items-center gap-1.5">
                    <Wrench className="h-3.5 w-3.5" />
                    Asset ID: <span className="font-mono">{currentAsset.id}</span>
                  </span>
                  {confirmDelete ? (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-red-600 font-semibold flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5" /> Remove asset?
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAsset()}
                        className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="px-3 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 text-xs font-bold"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="flex items-center gap-1 text-xs font-bold text-red-600 hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove Equipment
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Lightbox Photo Preview */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-[2400] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={() => setLightboxPhoto(null)}
        >
          <div
            className="relative max-w-3xl w-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxPhoto(null)}
              className="self-end p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
              aria-label="Close photo preview"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={lightboxPhoto.src}
              alt={lightboxPhoto.caption || 'Repair photo'}
              className="max-h-[78vh] w-auto rounded-2xl object-contain border border-white/10 shadow-2xl"
            />
            {lightboxPhoto.caption && (
              <p className="text-xs text-neutral-200 text-center max-w-lg">
                {lightboxPhoto.caption}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
