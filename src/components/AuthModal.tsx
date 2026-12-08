import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Crown,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import {
  clearPendingRegistration,
  fetchAuthStatus,
  fetchRegistrationStatus,
  getPendingRegistration,
  loginAccount,
  type PendingRegistrationRecord,
  registerStaffAccount,
  setupAdminAccount,
  type AuthStatus,
} from '../lib/teamSync';
import type { User } from '../types';

interface AuthModalProps {
  onAuthSuccess: (auth: { token: string; user: User; remember: boolean }) => void;
  sessionNotice?: string | null;
}

export const AuthModal: React.FC<AuthModalProps> = ({ onAuthSuccess, sessionNotice }) => {
  const [statusLoading, setStatusLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    needsAdminSetup: false,
    hasEnvAdminPasscode: false,
  });

  const [savedPending, setSavedPending] = useState<PendingRegistrationRecord | null>(() =>
    getPendingRegistration()
  );
  const [pendingServerStatus, setPendingServerStatus] = useState<
    'pending' | 'active' | 'rejected' | 'not_found' | null
  >(null);
  const [checkingPending, setCheckingPending] = useState(false);

  const [mode, setMode] = useState<'login' | 'register' | 'setup-admin'>('login');
  const [nameInput, setNameInput] = useState(() => getPendingRegistration()?.name ?? '');
  const [passwordInput, setPasswordInput] = useState('');
  const [adminPasscodeInput, setAdminPasscodeInput] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingNotice, setPendingNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchAuthStatus()
      .then((status) => {
        if (!active) return;
        setAuthStatus(status);
        if (status.needsAdminSetup) {
          setMode('setup-admin');
        }
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const checkPendingStatusOnce = async (record: PendingRegistrationRecord | null) => {
    if (!record?.checkId) return;
    setCheckingPending(true);
    try {
      const res = await fetchRegistrationStatus(record.checkId);
      if (!res) return;
      setPendingServerStatus(res.status);
      if (res.status === 'active') {
        setMode('login');
        setNameInput(res.name || record.name);
      }
    } finally {
      setCheckingPending(false);
    }
  };

  useEffect(() => {
    if (!savedPending?.checkId) return;
    void checkPendingStatusOnce(savedPending);
    const interval = setInterval(() => {
      void checkPendingStatusOnce(savedPending);
    }, 5000);
    return () => clearInterval(interval);
  }, [savedPending]);

  const switchMode = (nextMode: 'login' | 'register' | 'setup-admin') => {
    setMode(nextMode);
    setErrorMsg(null);
    setPendingNotice(null);
    setPasswordInput('');
    setAdminPasscodeInput('');
  };

  const handleDismissPending = () => {
    clearPendingRegistration();
    setSavedPending(null);
    setPendingServerStatus(null);
    setPendingNotice(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setPendingNotice(null);

    const cleanName = nameInput.trim();
    if (cleanName.length < 2) {
      setErrorMsg('Введите имя (минимум 2 символа).');
      return;
    }
    if (passwordInput.length < 4) {
      setErrorMsg('Пароль должен содержать минимум 4 символа.');
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'setup-admin') {
        const result = await setupAdminAccount({
          name: cleanName,
          password: passwordInput,
          adminPasscode: authStatus.hasEnvAdminPasscode ? adminPasscodeInput : undefined,
        });
        onAuthSuccess({ ...result, remember: rememberMe });
      } else if (mode === 'register') {
        const result = await registerStaffAccount({
          name: cleanName,
          password: passwordInput,
        });
        if (result.pendingApproval) {
          const nextPending = getPendingRegistration() || {
            name: result.name || cleanName,
            checkId: result.checkId,
            createdAt: new Date().toISOString(),
          };
          setSavedPending(nextPending);
          setPendingServerStatus('pending');
          setMode('login');
          setPasswordInput('');
          setPendingNotice(
            result.message ||
              'Заявка на регистрацию отправлена. Можно закрыть приложение — статус сохранится.'
          );
        } else if (result.token && result.user) {
          onAuthSuccess({ token: result.token, user: result.user, remember: rememberMe });
        }
      } else {
        const result = await loginAccount({
          name: cleanName,
          password: passwordInput,
        });
        onAuthSuccess({ ...result, remember: rememberMe });
      }
    } catch (err: unknown) {
      const updatedPending = getPendingRegistration();
      if (updatedPending) {
        setSavedPending(updatedPending);
        setPendingServerStatus('pending');
      }
      setErrorMsg(err instanceof Error ? err.message : 'Ошибка входа. Попробуйте снова.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-md rounded-3xl bg-[#181c22] border border-[#2a323d] p-6 sm:p-8 shadow-2xl space-y-6 text-slate-100 my-auto">
        <div className="text-center space-y-2">
          <div className="inline-flex p-3 rounded-2xl bg-amber-500/10 text-amber-500 border border-amber-500/20 mb-1">
            {mode === 'setup-admin' ? <Crown className="w-8 h-8" /> : <Lock className="w-8 h-8" />}
          </div>
          <h2 className="text-xl sm:text-2xl font-bold tracking-tight font-serif text-amber-400">
            ОАО СмоRRик Кузня
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            {mode === 'setup-admin'
              ? 'Первый запуск: создайте главный аккаунт владельца (администратора)'
              : 'Система учёта кухни с авторизацией и подтверждением заявок'}
          </p>
        </div>

        {statusLoading ? (
          <div className="py-10 flex flex-col items-center gap-3 text-slate-400 text-xs">
            <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
            <span>Проверка подключения к серверу...</span>
          </div>
        ) : (
          <>
            {/* Mode Switcher */}
            {authStatus.needsAdminSetup ? (
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-900 border border-slate-800 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => switchMode('setup-admin')}
                  className={`py-2 rounded-lg transition-colors cursor-pointer ${
                    mode === 'setup-admin'
                      ? 'bg-amber-600 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Я владелец (Админ)
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`py-2 rounded-lg transition-colors cursor-pointer ${
                    mode === 'register'
                      ? 'bg-amber-600 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Я сотрудник
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-900 border border-slate-800 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`py-2 rounded-lg transition-colors cursor-pointer ${
                    mode === 'login'
                      ? 'bg-amber-600 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`py-2 rounded-lg transition-colors cursor-pointer ${
                    mode === 'register'
                      ? 'bg-amber-600 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Регистрация
                </button>
              </div>
            )}

            {sessionNotice && !errorMsg && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 flex items-start gap-2 leading-relaxed">
                <Clock className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                <span>{sessionNotice}</span>
              </div>
            )}

            {savedPending && (
              <div
                className={`rounded-xl border p-3.5 text-xs space-y-2 leading-relaxed ${
                  pendingServerStatus === 'active'
                    ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-200'
                    : pendingServerStatus === 'rejected' || pendingServerStatus === 'not_found'
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                <div className="flex items-start gap-2">
                  {pendingServerStatus === 'active' ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" />
                  ) : pendingServerStatus === 'rejected' || pendingServerStatus === 'not_found' ? (
                    <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                  ) : (
                    <Clock className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                  )}
                  <div className="space-y-1 flex-1">
                    {pendingServerStatus === 'active' ? (
                      <span>
                        Администратор одобрил доступ для <strong>{savedPending.name}</strong>! Введите пароль и нажмите «Войти в систему».
                      </span>
                    ) : pendingServerStatus === 'rejected' ? (
                      <span>
                        Заявка на регистрацию для <strong>{savedPending.name}</strong> отклонена администратором.
                      </span>
                    ) : pendingServerStatus === 'not_found' ? (
                      <span>
                        Заявка для <strong>{savedPending.name}</strong> не найдена на сервере (возможно, сервер перезапускался или открыт другой адрес). Перейдите во вкладку «Регистрация» и отправьте заявку снова.
                      </span>
                    ) : (
                      <span>
                        Заявка для <strong>{savedPending.name}</strong> отправлена и ждёт одобрения администратора. Можно закрыть приложение — статус сохранится.
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {savedPending.checkId && pendingServerStatus !== 'active' && (
                    <button
                      type="button"
                      disabled={checkingPending}
                      onClick={() => void checkPendingStatusOnce(savedPending)}
                      className="px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-900 border border-slate-700 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingPending ? 'animate-spin' : ''}`} />
                      <span>Проверить статус</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleDismissPending}
                    className="px-2.5 py-1 rounded-lg text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
                  >
                    Скрыть / другой аккаунт
                  </button>
                </div>
              </div>
            )}

            {pendingNotice && !savedPending && (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 flex items-start gap-2 leading-relaxed">
                <Clock className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
                <span>{pendingNotice}</span>
              </div>
            )}

            {errorMsg && (
              <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-300 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              {mode === 'setup-admin' && (
                <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200 leading-relaxed">
                  Только администратор сможет загружать накладные, менять справочник цен и подтверждать заявки сотрудников на списание.
                </div>
              )}

              {mode === 'register' && (
                <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 text-xs text-slate-300 leading-relaxed">
                  Регистрация отправляет заявку <strong>администратору</strong>. После одобрения вы сможете войти под своим именем и паролем и оформлять списания.
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="auth-name" className="block text-xs font-semibold text-slate-300">
                  {mode === 'login' ? 'Имя пользователя' : 'Ваше имя (например: Максим или Иван)'}
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="username"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={mode === 'setup-admin' ? 'Максим (Управляющий)' : 'Введите ваше имя'}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-700 bg-slate-900 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  autoFocus
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="auth-password" className="block text-xs font-semibold text-slate-300">
                  Пароль
                </label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder={mode === 'login' ? 'Введите пароль' : 'Минимум 4 символа'}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-700 bg-slate-900 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
                  required
                />
              </div>

              {mode === 'setup-admin' && authStatus.hasEnvAdminPasscode && (
                <div className="space-y-1.5">
                  <label htmlFor="admin-passcode" className="block text-xs font-semibold text-slate-300">
                    Секретный код администратора
                  </label>
                  <input
                    id="admin-passcode"
                    type="password"
                    value={adminPasscodeInput}
                    onChange={(e) => setAdminPasscodeInput(e.target.value)}
                    placeholder="Код из настроек сервера"
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-700 bg-slate-900 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    required
                  />
                </div>
              )}

              {mode !== 'register' && (
                <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none pt-0.5">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-600 bg-slate-900 accent-amber-500 cursor-pointer"
                  />
                  <span>Запомнить вход на этом устройстве</span>
                </label>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full min-h-[46px] rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-60 text-slate-950 font-bold text-sm tracking-wide shadow-lg transition-colors cursor-pointer flex items-center justify-center gap-2"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : mode === 'setup-admin' ? (
                  <Crown className="w-4 h-4" />
                ) : mode === 'register' ? (
                  <UserPlus className="w-4 h-4" />
                ) : (
                  <UserCheck className="w-4 h-4" />
                )}
                <span>
                  {mode === 'setup-admin'
                    ? 'Создать аккаунт администратора'
                    : mode === 'register'
                      ? 'Отправить заявку на регистрацию'
                      : 'Войти в систему'}
                </span>
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
