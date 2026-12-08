import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Eye,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import type { ManagedUser } from '../lib/teamSync';
import { formatDateTimeRu, formatQty, formatRub, formatUnitPriceRub } from '../lib/utils';
import type { WriteOffRequest } from '../types';

interface RequestsAdminViewProps {
  requests: WriteOffRequest[];
  users?: ManagedUser[];
  syncRoomId?: string;
  defaultRoomId?: string;
  onRefresh?: () => Promise<void> | void;
  onResetRoom?: () => void;
  onApprove: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  onReject: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  onDelete: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  onApproveUser?: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  onRejectUser?: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  onDeleteUser?: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void;
}

export const RequestsAdminView: React.FC<RequestsAdminViewProps> = ({
  requests,
  users = [],
  syncRoomId,
  defaultRoomId,
  onRefresh,
  onResetRoom,
  onApprove,
  onReject,
  onDelete,
  onApproveUser,
  onRejectUser,
  onDeleteUser,
}) => {
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [processingUserId, setProcessingUserId] = useState<string | null>(null);
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const pendingRequests = requests.filter((r) => r.status === 'pending');
  const pastRequests = requests.filter((r) => r.status !== 'pending');

  const staffUsers = users.filter((u) => u.role !== 'admin');
  const pendingUsers = staffUsers.filter((u) => u.status === 'pending');
  const otherUsers = staffUsers.filter((u) => u.status !== 'pending');

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleAction = async (
    id: string,
    fn: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void
  ) => {
    setErrorMsg(null);
    setProcessingId(id);
    try {
      const res = await fn(id);
      if (res && res.ok === false) {
        setErrorMsg(res.error || 'Не удалось обновить заявку.');
      } else {
        setConfirmDeleteId((prev) => (prev === id ? null : prev));
      }
    } finally {
      setProcessingId(null);
    }
  };

  const handleUserAction = async (
    id: string,
    fn?: (id: string) => Promise<{ ok: boolean; error?: string } | void> | void
  ) => {
    if (!fn) return;
    setErrorMsg(null);
    setProcessingUserId(id);
    try {
      const res = await fn(id);
      if (res && res.ok === false) {
        setErrorMsg(res.error || 'Не удалось обновить статус сотрудника.');
      } else {
        setConfirmDeleteUserId((prev) => (prev === id ? null : prev));
      }
    } finally {
      setProcessingUserId(null);
    }
  };

  const handleManualRefresh = async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const hasCustomRoom = Boolean(syncRoomId && defaultRoomId && syncRoomId !== defaultRoomId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold font-serif text-amber-400">
            Заявки и доступ сотрудников
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
            Одобрение новых регистраций, просмотр состава списаний, подтверждение и удаление записей
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onRefresh && (
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void handleManualRefresh()}
              className="min-h-[34px] px-3 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Обновить</span>
            </button>
          )}
          <div className="px-3 py-1.5 rounded-xl bg-amber-500/10 text-amber-400 border border-amber-500/30 text-xs font-bold font-num">
            Ожидают: {pendingRequests.length + pendingUsers.length}
          </div>
        </div>
      </div>

      {hasCustomRoom && (
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            Устройство подключено к отдельной группе: <strong>{syncRoomId}</strong> (может отличаться от общей).
          </span>
          {onResetRoom && (
            <button
              type="button"
              onClick={onResetRoom}
              className="px-3 py-1 rounded-lg bg-amber-500 text-slate-950 font-bold text-xs cursor-pointer"
            >
              Вернуть общую группу
            </button>
          )}
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-300 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
          <span>{errorMsg}</span>
        </div>
      )}

      {pendingUsers.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-amber-300 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-amber-400" />
              <span>Новые заявки на регистрацию ({pendingUsers.length})</span>
            </h2>
          </div>

          <div className="space-y-2.5">
            {pendingUsers.map((u) => {
              const busy = processingUserId === u.id;
              return (
                <div
                  key={u.id}
                  className="rounded-2xl bg-[#181c22] border border-amber-500/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-lg"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-100">{u.name}</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Ожидает одобрения
                      </span>
                    </div>
                    <div className="text-xs text-slate-400">
                      Заявка подана: {formatDateTimeRu(u.createdAt)} · Роль: Сотрудник
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUserAction(u.id, onRejectUser)}
                      className="min-h-[38px] px-3.5 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 text-rose-300 border border-rose-500/30 rounded-xl text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <UserX className="w-3.5 h-3.5" />
                      <span>Отклонить</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleUserAction(u.id, onApproveUser)}
                      className="min-h-[38px] px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold rounded-xl text-xs shadow-md transition-colors cursor-pointer inline-flex items-center gap-1.5"
                    >
                      {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserCheck className="w-3.5 h-3.5" />}
                      <span>Одобрить доступ</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {pendingRequests.length === 0 ? (
        <div className="rounded-2xl bg-[#181c22] border border-[#2a323d] p-10 text-center space-y-3">
          <ShieldCheck className="w-12 h-12 text-emerald-500 mx-auto opacity-80" />
          <div className="text-sm font-semibold text-slate-200">Нет новых заявок</div>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            Когда сотрудники оформят списание продуктов, оно появится здесь для вашей проверки и подтверждения.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {pendingRequests.map((req) => {
            const busy = processingId === req.id;
            const isConfirmingDelete = confirmDeleteId === req.id;
            const isExpanded = expandedIds[req.id] ?? true;

            return (
              <div
                key={req.id}
                className="rounded-2xl bg-[#181c22] border border-amber-500/40 p-5 space-y-4 shadow-xl relative overflow-hidden"
              >
                <div className="absolute top-0 right-0 px-3 py-1 bg-amber-500 text-slate-950 font-bold text-[10px] uppercase tracking-wider rounded-bl-xl">
                  На рассмотрении
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#2a323d] pb-3 pt-2 sm:pt-0">
                  <div>
                    <div className="text-sm font-bold text-amber-400">
                      Сотрудник: {req.authorName}
                    </div>
                    <div className="text-xs text-slate-400">
                      Дата: {req.dateKey} · Персонал: {req.staffCount} чел.
                      {req.comment && ` · Примечание: «${req.comment}»`}
                    </div>
                  </div>
                  <div className="font-num text-lg font-extrabold text-amber-300">
                    {formatRub(req.totalAmount)}
                  </div>
                </div>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => toggleExpand(req.id)}
                    className="flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-amber-300 uppercase tracking-wider cursor-pointer"
                  >
                    <Eye className="w-3.5 h-3.5 text-amber-400" />
                    <span>Что взяли ({req.items.length} поз.)</span>
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>

                  {isExpanded && (
                    <div className="divide-y divide-[#2a323d] max-h-64 overflow-y-auto pr-1 rounded-xl bg-slate-900/40 px-3">
                      {req.items.map((item, idx) => (
                        <div key={idx} className="py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <span className="font-medium text-slate-200">{item.productName}</span>
                            <span className="text-slate-400 ml-2 font-num">
                              {formatQty(item.quantity)} {item.unit} × {formatUnitPriceRub(item.unitPrice, item.unit)}
                            </span>
                          </div>
                          <span className="font-num font-bold text-slate-100 shrink-0">
                            {formatRub(item.total)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#2a323d]">
                  {isConfirmingDelete ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleAction(req.id, onDelete)}
                        className="min-h-[38px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-xs font-bold text-white cursor-pointer"
                      >
                        Точно удалить
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 cursor-pointer"
                      >
                        Отмена
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(req.id)}
                      className="min-h-[40px] px-3 py-2 text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 rounded-xl text-xs font-semibold transition-colors cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Удалить</span>
                    </button>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 ml-auto">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(req.id, onReject)}
                      className="min-h-[40px] px-4 py-2 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-50 text-rose-300 border border-rose-500/30 rounded-xl text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      <X className="w-4 h-4" />
                      <span>Отклонить</span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAction(req.id, onApprove)}
                      className="min-h-[40px] px-5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-slate-950 font-bold rounded-xl text-xs shadow-lg transition-colors cursor-pointer flex items-center gap-1.5"
                    >
                      {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                      <span>Подтвердить и провести списание</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pastRequests.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-[#2a323d]">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-300">История заявок ({pastRequests.length})</h2>
          </div>
          <div className="space-y-2.5">
            {pastRequests.slice(0, 50).map((req) => {
              const busy = processingId === req.id;
              const isExpanded = Boolean(expandedIds[req.id]);
              const isConfirmingDelete = confirmDeleteId === req.id;
              const previewSummary = req.items
                .slice(0, 3)
                .map((it) => `${it.productName} (${formatQty(it.quantity)} ${it.unit})`)
                .join(', ');
              const extraCount = req.items.length > 3 ? ` + ещё ${req.items.length - 3}` : '';

              return (
                <div
                  key={req.id}
                  className="rounded-xl bg-[#181c22] border border-[#2a323d] p-4 space-y-3 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <div className="min-w-0 space-y-1">
                      <div className="font-medium text-slate-200 flex flex-wrap items-center gap-2">
                        <span className="font-bold text-slate-100">{req.authorName}</span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            req.status === 'approved'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {req.status === 'approved' ? 'Подтверждено' : 'Отклонено'}
                        </span>
                        <span className="text-slate-400 text-[11px] font-num">
                          {req.dateKey} · {formatRub(req.totalAmount)}
                        </span>
                      </div>

                      {!isExpanded && req.items.length > 0 && (
                        <div className="text-slate-400 text-[11px] truncate">
                          Взяли: {previewSummary}
                          {extraCount}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleExpand(req.id)}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5 text-amber-400" />
                        <span>{isExpanded ? 'Скрыть состав' : `Что взяли (${req.items.length})`}</span>
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>

                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleAction(req.id, onDelete)}
                            className="min-h-[36px] px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                          >
                            {busy ? '...' : 'Удалить'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[36px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                          >
                            Отмена
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(req.id)}
                          aria-label="Удалить заявку"
                          title="Удалить заявку из списка"
                          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-2 border-t border-[#2a323d] space-y-2">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                        <span>Персонал: {req.staffCount} чел.</span>
                        {req.comment && <span>Примечание: «{req.comment}»</span>}
                        {req.reviewedAt && (
                          <span>
                            Проверено: {formatDateTimeRu(req.reviewedAt)}
                            {req.reviewedBy ? ` (${req.reviewedBy})` : ''}
                          </span>
                        )}
                      </div>

                      <div className="divide-y divide-[#2a323d] rounded-xl bg-slate-900/50 px-3">
                        {req.items.map((item, idx) => (
                          <div key={idx} className="py-2 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <span className="font-medium text-slate-200">{item.productName}</span>
                              <span className="text-slate-400 ml-2 font-num">
                                {formatQty(item.quantity)} {item.unit} × {formatUnitPriceRub(item.unitPrice, item.unit)}
                              </span>
                            </div>
                            <span className="font-num font-semibold text-slate-100 shrink-0">
                              {formatRub(item.total)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-3 pt-4 border-t border-[#2a323d]">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-300 flex items-center gap-2">
            <Users className="w-4 h-4 text-amber-400" />
            <span>Сотрудники и доступ ({staffUsers.length})</span>
          </h2>
        </div>

        {otherUsers.length === 0 ? (
          <div className="rounded-xl bg-[#181c22] border border-[#2a323d] p-4 text-xs text-slate-400">
            {pendingUsers.length > 0
              ? 'Пока нет других аккаунтов сотрудников — одобрите или отклоните новые заявки выше.'
              : 'Зарегистрированных сотрудников пока нет.'}
          </div>
        ) : (
          <div className="space-y-2">
            {otherUsers.map((u) => {
              const busy = processingUserId === u.id;
              const isConfirmingDelete = confirmDeleteUserId === u.id;
              const isActive = u.status === 'active';

              return (
                <div
                  key={u.id}
                  className="rounded-xl bg-[#181c22] border border-[#2a323d] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-100 text-sm">{u.name}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          isActive
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                        }`}
                      >
                        {isActive ? 'Активен' : 'Отклонён'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Зарегистрирован: {formatDateTimeRu(u.createdAt)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isActive ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleUserAction(u.id, onRejectUser)}
                        className="min-h-[34px] px-3 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 disabled:opacity-50 text-slate-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <UserX className="w-3.5 h-3.5 text-rose-400" />
                        <span>Отозвать доступ</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleUserAction(u.id, onApproveUser)}
                        className="min-h-[34px] px-3 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 disabled:opacity-50 text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Одобрить</span>
                      </button>
                    )}

                    {isConfirmingDelete ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleUserAction(u.id, onDeleteUser)}
                          className="min-h-[34px] px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                        >
                          {busy ? '...' : 'Удалить'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteUserId(null)}
                          className="min-h-[34px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
                        >
                          Отмена
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmDeleteUserId(u.id)}
                        aria-label="Удалить сотрудника"
                        title="Удалить учётную запись"
                        className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
