import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  Camera,
  Check,
  ChefHat,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Filter,
  ImagePlus,
  Loader2,
  MessageCircle,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  User as UserIcon,
  Users,
  X,
} from 'lucide-react';
import {
  deleteAdminAiLogInquiry,
  deleteTeamChatMessageRest,
  fetchAdminAiLog,
  fetchTeamChatSnapshot,
  getTeamChatWsUrl,
  type OnlineUserPresence,
  postTeamChatMessageRest,
  sendStaffChatMessage,
  type StaffAiInquiry,
  type StaffChatHistoryItem,
  type TeamChatMessage,
} from '../lib/teamSync';
import { formatDateTimeRu, formatTimeRu } from '../lib/utils';

interface StaffChatWidgetProps {
  currentUserId: string;
  currentUserName: string;
  currentUserRole: 'admin' | 'staff';
  roomId: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onPresenceChange?: (users: OnlineUserPresence[]) => void;
  onUnreadCountChange?: (count: number) => void;
  bottomOffsetClass?: string;
}

interface UiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  imagePreviewUrl?: string;
  reasoningLevel?: 'high' | 'xhigh' | 'standard';
  createdAt: number;
}

const STARTER_PROMPTS = [
  'Что можно приготовить на стафф-питание из наших продуктов?',
  'Пересчитай классическую солянку на 20 порций (брутто/нетто)',
  'Чем можно заменить сливки 33% в сливочном соусе без потери текстуры?',
];

function renderFormattedLine(line: string, lineKey: number): React.ReactNode {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return (
    <span key={lineKey}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={idx} className="font-bold text-amber-200">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </span>
  );
}

function renderMessageBody(text: string): React.ReactNode {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 break-words">
      {lines.map((line, idx) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <div key={idx} className="h-1" />;
        }
        if (/^#{1,3}\s+/.test(trimmed)) {
          return (
            <div key={idx} className="font-bold text-amber-300 pt-1">
              {renderFormattedLine(trimmed.replace(/^#{1,3}\s+/, ''), idx)}
            </div>
          );
        }
        if (/^[-*•]\s+/.test(trimmed)) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="text-amber-400 shrink-0 mt-0.5">•</span>
              <span>{renderFormattedLine(trimmed.replace(/^[-*•]\s+/, ''), idx)}</span>
            </div>
          );
        }
        return <div key={idx}>{renderFormattedLine(line, idx)}</div>;
      })}
    </div>
  );
}

async function prepareImageAttachment(
  file: File
): Promise<{ mimeType: string; base64Data: string; previewUrl: string }> {
  const allowed = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
  if (!allowed.has(file.type)) {
    throw new Error('Поддерживаются только изображения JPG, PNG или WEBP.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const imageEl = new Image();
    imageEl.onload = () => resolve(imageEl);
    imageEl.onerror = () => reject(new Error('Некорректный файл изображения.'));
    imageEl.src = rawDataUrl;
  });

  const maxSide = 1400;
  let targetWidth = img.width;
  let targetHeight = img.height;
  if (targetWidth > maxSide || targetHeight > maxSide) {
    if (targetWidth >= targetHeight) {
      targetHeight = Math.round((targetHeight * maxSide) / targetWidth);
      targetWidth = maxSide;
    } else {
      targetWidth = Math.round((targetWidth * maxSide) / targetHeight);
      targetHeight = maxSide;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Не удалось обработать изображение.');
  }
  ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

  const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const outDataUrl = canvas.toDataURL(outMime, 0.88);
  const commaIdx = outDataUrl.indexOf(',');
  const base64Data = commaIdx >= 0 ? outDataUrl.slice(commaIdx + 1) : '';
  if (!base64Data) {
    throw new Error('Не удалось подготовить изображение.');
  }
  return { mimeType: outMime, base64Data, previewUrl: outDataUrl };
}

export const StaffChatWidget: React.FC<StaffChatWidgetProps> = ({
  currentUserId,
  currentUserName,
  currentUserRole,
  roomId,
  open: controlledOpen,
  onOpenChange,
  onPresenceChange,
  onUnreadCountChange,
  bottomOffsetClass = 'bottom-20 md:bottom-6 right-4 md:right-6',
}) => {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next);
    } else {
      setInternalOpen(next);
    }
  };

  const [activeTab, setActiveTab] = useState<'team' | 'ai'>('team');
  const [rosterExpanded, setRosterExpanded] = useState(true);

  // Real-time team chat & online presence state
  const [teamMessages, setTeamMessages] = useState<TeamChatMessage[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<OnlineUserPresence[]>([]);
  const [teamInput, setTeamInput] = useState('');
  const [teamSending, setTeamSending] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);

  // AI kitchen helper state (private per staff member)
  const aiStorageKey = `smorrik_staff_ai_${roomId}_${currentUserId}`;
  const [aiMessages, setAiMessages] = useState<UiChatMessage[]>(() => {
    try {
      const saved = localStorage.getItem(aiStorageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem(aiStorageKey, JSON.stringify(aiMessages.slice(-50)));
    } catch {}
  }, [aiMessages, aiStorageKey]);

  const [aiInput, setAiInput] = useState('');
  const [deepReasoning, setDeepReasoning] = useState(true);
  const [pendingImage, setPendingImage] = useState<{
    mimeType: string;
    base64Data: string;
    previewUrl: string;
  } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiErrorMsg, setAiErrorMsg] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Admin AI Audit State (visible ONLY to admin)
  const [adminAiSubTab, setAdminAiSubTab] = useState<'my_chat' | 'staff_logs'>('my_chat');
  const [adminAiInquiries, setAdminAiInquiries] = useState<StaffAiInquiry[]>([]);
  const [adminAiLoading, setAdminAiLoading] = useState(false);
  const [adminAiFilterUser, setAdminAiFilterUser] = useState<string>('all');
  const [confirmClearAudit, setConfirmClearAudit] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const teamEndRef = useRef<HTMLDivElement | null>(null);
  const aiEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const onPresenceChangeRef = useRef(onPresenceChange);
  onPresenceChangeRef.current = onPresenceChange;
  const onUnreadCountChangeRef = useRef(onUnreadCountChange);
  onUnreadCountChangeRef.current = onUnreadCountChange;

  useEffect(() => {
    onUnreadCountChangeRef.current?.(unreadCount);
  }, [unreadCount]);

  useEffect(() => {
    if (open && activeTab === 'team') {
      setUnreadCount(0);
      teamEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, activeTab, teamMessages.length]);

  useEffect(() => {
    if (open && activeTab === 'ai') {
      aiEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [aiMessages, open, activeTab, aiLoading]);

  // Live WebSocket connection for team chat + online presence
  useEffect(() => {
    let active = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;

    const applyIncomingMessage = (incoming: TeamChatMessage, isInitialSync = false) => {
      setTeamMessages((prev) => {
        const existsIdx = prev.findIndex(
          (m) =>
            m.id === incoming.id ||
            (incoming.clientMsgId && m.clientMsgId === incoming.clientMsgId)
        );
        if (existsIdx >= 0) {
          const next = [...prev];
          next[existsIdx] = incoming;
          return next;
        }
        return [...prev, incoming].slice(-200);
      });

      if (
        !isInitialSync &&
        incoming.senderId !== currentUserId &&
        (!openRef.current || activeTabRef.current !== 'team')
      ) {
        setUnreadCount((c) => c + 1);
      }
    };

    const connectWs = () => {
      if (!active) return;
      const wsUrl = getTeamChatWsUrl(roomId);
      if (!wsUrl) return;

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active) {
          ws.close();
          return;
        }
        attempt = 0;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        let payload: {
          type?: string;
          messages?: TeamChatMessage[];
          onlineUsers?: OnlineUserPresence[];
          message?: TeamChatMessage;
          messageId?: string;
          inquiry?: StaffAiInquiry;
        };
        try {
          payload = JSON.parse(String(event.data));
        } catch {
          return;
        }

        if (payload.type === 'ai:inquiry' && payload.inquiry && currentUserRole === 'admin') {
          const inc = payload.inquiry;
          setAdminAiInquiries((prev) => {
            if (prev.some((item) => item.id === inc.id)) return prev;
            return [inc, ...prev];
          });
          return;
        }

        if (payload.type === 'chat:init') {
          if (Array.isArray(payload.messages)) {
            setTeamMessages((prev) => {
              const byId = new Map<string, TeamChatMessage>();
              for (const m of payload.messages!) {
                byId.set(m.id, m);
              }
              // Keep any optimistic local messages not yet confirmed
              for (const m of prev) {
                if (m.id.startsWith('opt-')) {
                  const confirmed = payload.messages!.some(
                    (srv) => srv.clientMsgId && srv.clientMsgId === m.clientMsgId
                  );
                  if (!confirmed) {
                    byId.set(m.id, m);
                  }
                }
              }
              return Array.from(byId.values())
                .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
                .slice(-200);
            });
          }
          if (Array.isArray(payload.onlineUsers)) {
            const nextOnline = payload.onlineUsers;
            setOnlineUsers(nextOnline);
            queueMicrotask(() => {
              onPresenceChangeRef.current?.(nextOnline);
            });
          }
          return;
        }

        if (payload.type === 'presence:update' && Array.isArray(payload.onlineUsers)) {
          const nextOnline = payload.onlineUsers;
          setOnlineUsers(nextOnline);
          queueMicrotask(() => {
            onPresenceChangeRef.current?.(nextOnline);
          });
          return;
        }

        if (payload.type === 'chat:message' && payload.message) {
          applyIncomingMessage(payload.message, false);
          return;
        }

        if (payload.type === 'chat:deleted' && payload.messageId) {
          setTeamMessages((prev) => prev.filter((m) => m.id !== payload.messageId));
        }
      };

      ws.onclose = () => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!active) return;
        attempt += 1;
        const delay = Math.min(10000, 1000 * attempt);
        reconnectTimer = setTimeout(() => {
          void connectWs();
        }, delay);
      };

      ws.onerror = () => {
        // onclose handles cleanup and reconnect
      };
    };

    void fetchTeamChatSnapshot(roomId).then((snapshot) => {
      if (!active || !snapshot) return;
      setTeamMessages((prev) => (prev.length === 0 ? snapshot.messages : prev));
      setOnlineUsers((prev) => {
        if (prev.length === 0) {
          onPresenceChangeRef.current?.(snapshot.onlineUsers);
          return snapshot.onlineUsers;
        }
        return prev;
      });
    });

    connectWs();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [roomId, currentUserId]);

  const handleSendTeamMessage = async () => {
    const text = teamInput.trim();
    if (!text || teamSending) return;

    const clientMsgId = `cmsg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMsg: TeamChatMessage = {
      id: `opt-${clientMsgId}`,
      clientMsgId,
      senderId: currentUserId,
      senderName: currentUserName,
      senderRole: currentUserRole,
      text,
      createdAt: new Date().toISOString(),
    };

    setTeamError(null);
    setTeamInput('');
    setTeamMessages((prev) => [...prev, optimisticMsg].slice(-200));

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chat:send', clientMsgId, text }));
      return;
    }

    setTeamSending(true);
    try {
      const saved = await postTeamChatMessageRest(roomId, text, clientMsgId);
      if (saved) {
        setTeamMessages((prev) =>
          prev.map((m) => (m.clientMsgId === clientMsgId ? saved : m))
        );
      } else {
        setTeamError('Нет соединения. Попробуйте ещё раз.');
        setTeamMessages((prev) => prev.filter((m) => m.clientMsgId !== clientMsgId));
        setTeamInput(text);
      }
    } finally {
      setTeamSending(false);
    }
  };

  const handleDeleteTeamMessage = async (messageId: string) => {
    const ws = wsRef.current;
    setTeamMessages((prev) => prev.filter((m) => m.id !== messageId));
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'chat:delete', messageId }));
      return;
    }
    await deleteTeamChatMessageRest(roomId, messageId);
  };

  // AI helper handlers
  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAiErrorMsg(null);
    try {
      const prepared = await prepareImageAttachment(file);
      setPendingImage(prepared);
    } catch (err: unknown) {
      setAiErrorMsg(err instanceof Error ? err.message : 'Не удалось прикрепить фото.');
    }
  };

  const handleSendAi = async (overrideText?: string) => {
    if (aiLoading) return;
    const textToSend = (overrideText ?? aiInput).trim();
    const attached = pendingImage;

    if (!textToSend && !attached) return;

    const userText = textToSend || 'Разбери это фото для кухни.';
    const userMsg: UiChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      text: userText,
      imagePreviewUrl: attached?.previewUrl,
      createdAt: Date.now(),
    };

    const nextMessages = [...aiMessages, userMsg];
    setAiMessages(nextMessages);
    if (!overrideText) setAiInput('');
    setPendingImage(null);
    setAiErrorMsg(null);
    setAiLoading(true);

    try {
      const historyPayload: StaffChatHistoryItem[] = nextMessages.map((m) => ({
        role: m.role,
        text: m.text,
      }));
      const res = await sendStaffChatMessage({
        messages: historyPayload,
        deepReasoning,
        roomId,
        image: attached
          ? { mimeType: attached.mimeType, base64Data: attached.base64Data }
          : null,
      });

      const botMsg: UiChatMessage = {
        id: `msg-${Date.now()}-a`,
        role: 'assistant',
        text: res.reply,
        reasoningLevel: res.reasoningLevel,
        createdAt: Date.now(),
      };
      setAiMessages((prev) => [...prev, botMsg]);
    } catch (err: unknown) {
      setAiErrorMsg(
        err instanceof Error ? err.message : 'Не удалось получить ответ от ИИ-помощника.'
      );
    } finally {
      setAiLoading(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleResetAi = () => {
    setAiMessages([]);
    setPendingImage(null);
    setAiErrorMsg(null);
  };

  const loadAdminAiLogs = async () => {
    if (currentUserRole !== 'admin') return;
    setAdminAiLoading(true);
    try {
      const logs = await fetchAdminAiLog(roomId);
      setAdminAiInquiries(logs);
    } finally {
      setAdminAiLoading(false);
    }
  };

  useEffect(() => {
    if (open && activeTab === 'ai' && currentUserRole === 'admin') {
      void loadAdminAiLogs();
    }
  }, [open, activeTab, currentUserRole, roomId]);

  const handleDeleteAdminInquiry = async (inquiryId: string) => {
    if (currentUserRole !== 'admin') return;
    setAdminAiInquiries((prev) => prev.filter((i) => i.id !== inquiryId));
    await deleteAdminAiLogInquiry(roomId, inquiryId);
  };

  const handleClearAllAdminInquiries = async () => {
    if (currentUserRole !== 'admin') return;
    setAdminAiInquiries([]);
    setConfirmClearAudit(false);
    await deleteAdminAiLogInquiry(roomId);
  };

  const filteredAdminInquiries =
    adminAiFilterUser === 'all'
      ? adminAiInquiries
      : adminAiInquiries.filter((i) => i.userName === adminAiFilterUser);

  const effectiveOnlineCount = Math.max(1, onlineUsers.length);

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => {
            setActiveTab('team');
            setOpen(true);
          }}
          aria-label="Открыть чат команды и список онлайн"
          className={`fixed z-40 ${bottomOffsetClass} min-h-[48px] px-4 py-2.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs sm:text-sm shadow-2xl border border-amber-300/60 transition-all cursor-pointer flex items-center gap-2`}
        >
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-600 opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-700" />
          </span>
          <MessageCircle className="w-4 h-4 shrink-0" />
          <span>Чат · {effectiveOnlineCount} онлайн</span>
          {unreadCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-slate-950 text-amber-400 font-num text-[11px] leading-none">
              +{unreadCount}
            </span>
          )}
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-end justify-end bg-slate-950/60 backdrop-blur-[2px] p-0 sm:p-5"
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full sm:w-[440px] h-[90dvh] sm:h-[650px] max-h-[92dvh] rounded-t-3xl sm:rounded-3xl bg-[#181c22] border border-[#2a323d] shadow-2xl flex flex-col overflow-hidden text-slate-100">
            {/* Header + Mode Switcher */}
            <div className="px-4 pt-3 pb-2.5 border-b border-[#2a323d] bg-[#14181e] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30 shrink-0">
                    {activeTab === 'team' ? (
                      <Users className="w-4 h-4" />
                    ) : (
                      <ChefHat className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-amber-400 truncate">
                      {activeTab === 'team' ? 'Чат команды' : 'Кулинарный ИИ (Qwen)'}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate flex items-center gap-1.5">
                      <span>{currentUserName}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-emerald-400 font-semibold">
                        Онлайн: {effectiveOnlineCount}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeTab === 'ai' && (
                    <>
                      {currentUserRole === 'admin' && adminAiSubTab === 'staff_logs' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void loadAdminAiLogs()}
                            disabled={adminAiLoading}
                            title="Обновить журнал запросов"
                            aria-label="Обновить журнал запросов"
                            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 hover:text-amber-300 cursor-pointer disabled:opacity-50"
                          >
                            <RotateCcw
                              className={`w-3.5 h-3.5 ${adminAiLoading ? 'animate-spin' : ''}`}
                            />
                          </button>

                          {adminAiInquiries.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (confirmClearAudit) {
                                  void handleClearAllAdminInquiries();
                                } else {
                                  setConfirmClearAudit(true);
                                  setTimeout(() => setConfirmClearAudit(false), 3000);
                                }
                              }}
                              title={
                                confirmClearAudit
                                  ? 'Нажмите ещё раз для подтверждения очистки'
                                  : 'Очистить журнал запросов'
                              }
                              aria-label="Очистить журнал"
                              className={`min-h-[34px] px-2.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1 border ${
                                confirmClearAudit
                                  ? 'bg-rose-500 text-white border-rose-400'
                                  : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-rose-300'
                              }`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>{confirmClearAudit ? 'Точно?' : 'Очистить'}</span>
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setDeepReasoning((v) => !v)}
                            title={
                              deepReasoning
                                ? 'Включено глубокое рассуждение для сложных расчётов'
                                : 'Стандартный быстрый режим рассуждения'
                            }
                            className={`min-h-[34px] px-2.5 rounded-xl text-[11px] font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 border ${
                              deepReasoning
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-slate-200'
                            }`}
                          >
                            <Brain className="w-3.5 h-3.5" />
                            <span>{deepReasoning ? 'Глубоко' : 'Обычно'}</span>
                          </button>

                          {aiMessages.length > 0 && (
                            <button
                              type="button"
                              onClick={handleResetAi}
                              title="Очистить диалог"
                              aria-label="Очистить диалог"
                              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Закрыть чат"
                    className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-900/90 border border-[#2a323d]">
                <button
                  type="button"
                  onClick={() => setActiveTab('team')}
                  className={`min-h-[34px] rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'team'
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Команда ({effectiveOnlineCount})</span>
                  {unreadCount > 0 && activeTab !== 'team' && (
                    <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-num leading-none">
                      {unreadCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('ai')}
                  className={`min-h-[34px] rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                    activeTab === 'ai'
                      ? 'bg-amber-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>ИИ-помощник</span>
                </button>
              </div>

              {/* Admin-only sub-tab switcher between personal conversation and staff inquiry audit log */}
              {currentUserRole === 'admin' && activeTab === 'ai' && (
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#1d222a] border border-[#2e3743]">
                  <button
                    type="button"
                    onClick={() => setAdminAiSubTab('my_chat')}
                    className={`min-h-[30px] rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                      adminAiSubTab === 'my_chat'
                        ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Мой диалог</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAdminAiSubTab('staff_logs');
                      void loadAdminAiLogs();
                    }}
                    className={`min-h-[30px] rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                      adminAiSubTab === 'staff_logs'
                        ? 'bg-amber-500 text-slate-950 font-bold shadow-sm'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Запросы кухни</span>
                    {adminAiInquiries.length > 0 && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-num ${
                          adminAiSubTab === 'staff_logs'
                            ? 'bg-slate-950 text-amber-300'
                            : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {adminAiInquiries.length}
                      </span>
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* TEAM CHAT & ONLINE PRESENCE */}
            {activeTab === 'team' ? (
              <>
                {/* Online Roster Bar */}
                <div className="px-4 py-2.5 border-b border-[#2a323d] bg-[#161a20] shrink-0">
                  <button
                    type="button"
                    onClick={() => setRosterExpanded((v) => !v)}
                    className="w-full flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <span className="inline-block w-2 h-2 rounded-full bg-emerald-400" />
                      <span>Кто сейчас онлайн ({onlineUsers.length})</span>
                    </span>
                    {rosterExpanded ? (
                      <ChevronUp className="w-4 h-4 text-slate-400" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-400" />
                    )}
                  </button>

                  {rosterExpanded && (
                    <div className="mt-2 flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                      {onlineUsers.length === 0 ? (
                        <span className="text-[11px] text-slate-400">
                          {currentUserName} (вы) — подключение...
                        </span>
                      ) : (
                        onlineUsers.map((u) => {
                          const isMe = u.id === currentUserId;
                          return (
                            <div
                              key={u.id}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] ${
                                isMe
                                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                                  : 'bg-slate-800/80 border-slate-700 text-slate-200'
                              }`}
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                              <span className="font-semibold truncate max-w-[120px]">
                                {u.name}
                              </span>
                              <span className="text-[10px] text-slate-400">
                                {u.role === 'admin' ? 'Админ' : 'Сотрудник'}
                                {isMe ? ' · вы' : ''}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                {/* Team Messages */}
                <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
                  {teamMessages.length === 0 ? (
                    <div className="py-10 text-center space-y-2">
                      <MessageCircle className="w-8 h-8 text-slate-600 mx-auto" />
                      <div className="text-xs font-semibold text-slate-300">
                        Общий чат кухни пуст
                      </div>
                      <p className="text-[11px] text-slate-500 max-w-[260px] mx-auto leading-relaxed">
                        Напишите сообщение — администратор и все сотрудники в сети получат его мгновенно.
                      </p>
                    </div>
                  ) : (
                    teamMessages.map((msg) => {
                      const isMine = msg.senderId === currentUserId;
                      const canDelete = isMine || currentUserRole === 'admin';
                      const timeLabel = formatTimeRu(msg.createdAt);

                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                        >
                          <div className="flex items-center gap-1.5 px-1 mb-0.5 text-[10px] text-slate-400">
                            <span className="font-semibold text-slate-300">
                              {isMine ? 'Вы' : msg.senderName}
                            </span>
                            <span
                              className={
                                msg.senderRole === 'admin' ? 'text-amber-400' : 'text-slate-500'
                              }
                            >
                              {msg.senderRole === 'admin' ? 'Админ' : 'Сотрудник'}
                            </span>
                            {timeLabel && <span className="font-num">{timeLabel}</span>}
                          </div>

                          <div
                            className={`group relative max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                              isMine
                                ? 'bg-amber-500 text-slate-950 font-medium rounded-br-sm'
                                : 'bg-[#212730] border border-[#2f3844] text-slate-100 rounded-bl-sm'
                            }`}
                          >
                            <div className="whitespace-pre-wrap break-words">{msg.text}</div>

                            {canDelete && !msg.id.startsWith('opt-') && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteTeamMessage(msg.id)}
                                title="Удалить сообщение"
                                aria-label="Удалить сообщение"
                                className={`mt-1 inline-flex items-center gap-1 text-[10px] opacity-60 hover:opacity-100 cursor-pointer ${
                                  isMine ? 'text-slate-900' : 'text-slate-400 hover:text-rose-300'
                                }`}
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Удалить</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}

                  {teamError && (
                    <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-2.5 text-xs text-rose-300 flex items-center gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
                      <span>{teamError}</span>
                    </div>
                  )}

                  <div ref={teamEndRef} />
                </div>

                {/* Team Input */}
                <div className="p-3 border-t border-[#2a323d] bg-[#14181e] shrink-0">
                  <div className="flex items-end gap-2">
                    <textarea
                      rows={1}
                      value={teamInput}
                      onChange={(e) => setTeamInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendTeamMessage();
                        }
                      }}
                      placeholder="Написать сообщение команде..."
                      className="flex-1 min-h-[42px] max-h-28 px-3.5 py-2.5 rounded-xl border border-slate-700 bg-slate-900 text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none"
                    />

                    <button
                      type="button"
                      disabled={teamSending || !teamInput.trim()}
                      onClick={() => void handleSendTeamMessage()}
                      aria-label="Отправить сообщение команде"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold cursor-pointer shrink-0 transition-colors"
                    >
                      {teamSending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </>
            ) : currentUserRole === 'admin' && adminAiSubTab === 'staff_logs' ? (
              /* ADMIN-ONLY: AUDIT LOG OF STAFF INQUIRIES */
              <>
                {/* User filter bar */}
                <div className="px-3.5 py-2 bg-[#161a20] border-b border-[#2a323d] flex items-center gap-2 overflow-x-auto shrink-0">
                  <span className="text-[11px] font-semibold text-slate-400 flex items-center gap-1 shrink-0">
                    <Filter className="w-3 h-3 text-amber-400" />
                    <span>Сотрудник:</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setAdminAiFilterUser('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                      adminAiFilterUser === 'all'
                        ? 'bg-amber-500 text-slate-950 font-bold'
                        : 'bg-slate-800 text-slate-300 hover:text-white'
                    }`}
                  >
                    Все ({adminAiInquiries.length})
                  </button>
                  {Array.from(new Set(adminAiInquiries.map((i) => i.userName))).map((name) => {
                    const count = adminAiInquiries.filter((i) => i.userName === name).length;
                    return (
                      <button
                        key={name}
                        type="button"
                        onClick={() => setAdminAiFilterUser(name)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          adminAiFilterUser === name
                            ? 'bg-amber-500 text-slate-950 font-bold'
                            : 'bg-slate-800 text-slate-300 hover:text-white'
                        }`}
                      >
                        {name} ({count})
                      </button>
                    );
                  })}
                </div>

                <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
                  {adminAiLoading && adminAiInquiries.length === 0 ? (
                    <div className="py-14 flex flex-col items-center justify-center gap-2 text-slate-400">
                      <Loader2 className="w-6 h-6 animate-spin text-amber-400" />
                      <span className="text-xs">Загрузка журнала запросов...</span>
                    </div>
                  ) : filteredAdminInquiries.length === 0 ? (
                    <div className="py-14 text-center space-y-2">
                      <ChefHat className="w-9 h-9 text-slate-600 mx-auto" />
                      <div className="text-xs font-semibold text-slate-300">
                        {adminAiInquiries.length === 0
                          ? 'Сотрудники пока не обращались к ИИ'
                          : 'По выбранному сотруднику запросов нет'}
                      </div>
                      <p className="text-[11px] text-slate-500 max-w-[280px] mx-auto leading-relaxed">
                        {adminAiInquiries.length === 0
                          ? 'Когда повара или персонал зададут Qwen вопрос по списаниям, рецептам или фото, их диалог появится здесь в реальном времени. Другие сотрудники эти диалоги не видят.'
                          : 'Выберите другого сотрудника в фильтре выше.'}
                      </p>
                    </div>
                  ) : (
                    filteredAdminInquiries.map((inq) => (
                      <div
                        key={inq.id}
                        className="rounded-2xl bg-[#1e232c] border border-[#2d3642] p-3.5 space-y-3 text-xs shadow-md"
                      >
                        <div className="flex items-center justify-between gap-2 border-b border-[#2d3642]/60 pb-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <div className="w-6 h-6 rounded-lg bg-amber-500/20 text-amber-400 flex items-center justify-center font-bold text-[11px] shrink-0">
                              {inq.userName.slice(0, 1).toUpperCase()}
                            </div>
                            <div className="min-w-0">
                              <span className="font-bold text-amber-300 truncate inline-block max-w-[150px]">
                                {inq.userName}
                              </span>
                              <span className="text-[10px] text-slate-400 ml-1.5">
                                {inq.userRole === 'admin' ? 'Администратор' : 'Сотрудник кухни'}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 text-[10px] text-slate-400 shrink-0">
                            <span>{formatDateTimeRu(inq.createdAt)}</span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteAdminInquiry(inq.id)}
                              title="Удалить запись из журнала"
                              aria-label="Удалить запись"
                              className="p-1 rounded hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 cursor-pointer transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Cook's question */}
                        <div className="rounded-xl bg-slate-900/90 border border-amber-500/20 p-2.5 space-y-1">
                          <div className="text-[10px] font-semibold text-amber-400 flex items-center justify-between">
                            <span>Вопрос сотрудника:</span>
                            {inq.hasImage && (
                              <span className="inline-flex items-center gap-1 text-[10px] text-amber-300">
                                <Camera className="w-3 h-3" />
                                <span>Фото прикреплено</span>
                              </span>
                            )}
                          </div>
                          <p className="text-slate-200 whitespace-pre-wrap break-words">{inq.prompt}</p>
                        </div>

                        {/* AI assistant answer */}
                        <div className="rounded-xl bg-[#14181e] border border-slate-800 p-2.5 space-y-2">
                          <div className="flex items-center justify-between text-[10px] text-slate-400 border-b border-slate-800 pb-1.5">
                            <span className="font-semibold text-emerald-400 flex items-center gap-1">
                              <Sparkles className="w-3 h-3" />
                              <span>Ответ {inq.modelUsed?.startsWith('qwen') ? 'Qwen' : 'ИИ-шефа'}:</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopy(inq.id, inq.reply)}
                              className="hover:text-amber-300 cursor-pointer flex items-center gap-1"
                            >
                              {copiedId === inq.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-400" />
                                  <span className="text-emerald-400">Скопировано</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Копировать</span>
                                </>
                              )}
                            </button>
                          </div>
                          <div className="text-slate-100 text-xs">
                            {renderMessageBody(inq.reply)}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              /* AI KITCHEN ASSISTANT TAB */
              <>
                <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">
                  {aiMessages.length === 0 && (
                    <div className="space-y-4 py-2">
                      <div className="rounded-2xl bg-slate-900/70 border border-slate-800 p-4 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                          <Sparkles className="w-4 h-4 text-amber-400" />
                          <span>ИИ-помощник Qwen для кухни</span>
                        </div>
                        <p className="text-xs text-slate-300 leading-relaxed">
                          Помогу рассчитать граммовки и техкарты на нужное количество порций, подобрать блюда из продуктов нашего справочника, подсказать замены или разобрать загруженное фото.
                        </p>
                      </div>

                      <div className="space-y-2">
                        <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider px-1">
                          Быстрые вопросы
                        </div>
                        {STARTER_PROMPTS.map((prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            onClick={() => void handleSendAi(prompt)}
                            className="w-full text-left px-3.5 py-2.5 rounded-xl bg-[#1f252d] hover:bg-[#262d37] border border-[#2d3642] text-xs text-slate-200 transition-colors cursor-pointer"
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {aiMessages.map((msg) => {
                    const isUser = msg.role === 'user';
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                      >
                        <div
                          className={`max-w-[88%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                            isUser
                              ? 'bg-amber-500 text-slate-950 font-medium rounded-br-sm'
                              : 'bg-[#212730] border border-[#2f3844] text-slate-100 rounded-bl-sm'
                          }`}
                        >
                          {msg.imagePreviewUrl && (
                            <img
                              src={msg.imagePreviewUrl}
                              alt="Прикреплённое фото"
                              className="mb-2 max-h-44 rounded-xl object-cover border border-black/20"
                            />
                          )}

                          {isUser ? (
                            <div className="whitespace-pre-wrap break-words">{msg.text}</div>
                          ) : (
                            renderMessageBody(msg.text)
                          )}

                          {!isUser && (
                            <div className="mt-2 pt-1.5 border-t border-slate-700/60 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                              <span>
                                {msg.reasoningLevel === 'xhigh'
                                  ? 'Глубокое рассуждение'
                                  : msg.reasoningLevel === 'high'
                                    ? 'Точный режим'
                                    : 'Быстрый ответ'}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleCopy(msg.id, msg.text)}
                                className="inline-flex items-center gap-1 hover:text-amber-300 cursor-pointer"
                              >
                                {copiedId === msg.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span className="text-emerald-400">Скопировано</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>Копировать</span>
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {aiLoading && (
                    <div className="flex items-start">
                      <div className="rounded-2xl rounded-bl-sm bg-[#212730] border border-[#2f3844] px-3.5 py-2.5 text-xs text-slate-300 flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0" />
                        <span>
                          {deepReasoning ? 'Обдумываю и считаю детали...' : 'Готовлю ответ...'}
                        </span>
                      </div>
                    </div>
                  )}

                  {aiErrorMsg && (
                    <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-300 flex items-start gap-2">
                      <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                      <span>{aiErrorMsg}</span>
                    </div>
                  )}

                  <div ref={aiEndRef} />
                </div>

                <div className="p-3 border-t border-[#2a323d] bg-[#14181e] space-y-2 shrink-0">
                  {pendingImage && (
                    <div className="flex items-center gap-2 p-2 rounded-xl bg-slate-900 border border-slate-700">
                      <img
                        src={pendingImage.previewUrl}
                        alt="Предпросмотр фото"
                        className="w-11 h-11 rounded-lg object-cover shrink-0"
                      />
                      <span className="text-xs text-slate-300 flex-1 truncate">
                        Фото прикреплено для разбора
                      </span>
                      <button
                        type="button"
                        onClick={() => setPendingImage(null)}
                        aria-label="Убрать фото"
                        className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-rose-300 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}

                  <div className="flex items-end gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => void handleImagePick(e)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={aiLoading}
                      title="Прикрепить фото блюда или продукта для разбора"
                      aria-label="Прикрепить фото"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl border border-slate-700 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-slate-300 hover:text-amber-300 cursor-pointer shrink-0"
                    >
                      <ImagePlus className="w-4 h-4" />
                    </button>

                    <textarea
                      rows={1}
                      value={aiInput}
                      onChange={(e) => setAiInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendAi();
                        }
                      }}
                      placeholder="Спросите про рецепт, расчёт или замену..."
                      className="flex-1 min-h-[42px] max-h-28 px-3.5 py-2.5 rounded-xl border border-slate-700 bg-slate-900 text-xs sm:text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500 resize-none"
                    />

                    <button
                      type="button"
                      disabled={aiLoading || (!aiInput.trim() && !pendingImage)}
                      onClick={() => void handleSendAi()}
                      aria-label="Отправить сообщение"
                      className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-bold cursor-pointer shrink-0 transition-colors"
                    >
                      {aiLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};
