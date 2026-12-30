import { useRef, useState, FormEvent } from 'react';
import { Button, MessagePlugin } from 'tdesign-react';
import { Eye, EyeOff, Layers } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { signIn, callFunction, getCurrentPermissionUserPayload } from '../lib/cloudbase';
import { usePermission } from '../contexts/PermissionContext';
import { loginErrorMessage } from '../utils/loginErrors';

/** 记录登录日志（成功/失败都记录） */
async function recordLogin(username: string, success: boolean, failReason?: string) {
  try {
    const currentUser = success ? await getCurrentPermissionUserPayload().catch(() => null) : null;
    await callFunction('manageLoginLogs', {
      data: {
        action: 'record',
        username,
        success,
        failReason,
        userAgent: navigator.userAgent || '',
        currentUser,
      },
    });
  } catch {
    // 记录日志失败不影响登录流程
  }
}

export function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const { refreshPermissions } = usePermission();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);

  const handleLogin = async (e?: FormEvent) => {
    e?.preventDefault();
    if (submitting.current) return;
    if (!username) { MessagePlugin.warning('请输入用户名'); return; }
    if (!password) { MessagePlugin.warning('请输入密码'); return; }

    submitting.current = true;
    setLoading(true);
    let authenticated = false;
    try {
      const { error } = await signIn(username, password);
      if (error) throw error;
      authenticated = true;
      if (!await refreshPermissions()) {
        MessagePlugin.error('账号已验证，但会话或权限加载失败，请重新登录');
        return;
      }
      void recordLogin(username, true);
      const returnTo = location.state?.from;
      const rawFrom = returnTo?.pathname || '/';
      // 避免跳回禁止访问页或登录页本身
      const from = ['/forbidden', '/login'].includes(rawFrom) ? '/' : rawFrom;
      navigate({ pathname: from, search: from === '/orders' ? returnTo?.search : '' }, { replace: true, state: { restoreWorkspace: from === '/' } });
      MessagePlugin.success('登录成功');
    } catch (error) {
      const message = authenticated ? '账号已验证，但权限加载失败，请重试' : loginErrorMessage(error);
      if (!authenticated) void recordLogin(username, false, message);
      MessagePlugin.error(message);
    } finally {
      setLoading(false);
      submitting.current = false;
    }
  };

  return (
    <main className="ui-login min-h-screen flex flex-col items-center justify-center gap-6 p-4">
      <form onSubmit={handleLogin} className="w-full max-w-[400px] rounded-2xl border border-line bg-white p-8 shadow-[0_12px_36px_rgba(15,23,42,0.06)]">
        <div className="text-center mb-8">
          <div className="w-14 h-14 bg-primary rounded-xl flex items-center justify-center mx-auto mb-4">
            <Layers size={28} className="text-white" />
          </div>
          <h1 className="text-2xl font-bold text-ink">租赁综合管理系统</h1>
          <p className="text-muted text-sm mt-2">请使用账号密码登录</p>
        </div>

        <div className="space-y-4">
          <div>
            <label htmlFor="login-user" className="block text-xs font-medium text-muted mb-1.5">用户名</label>
            <input id="login-user" name="username" autoComplete="username" value={username}
              onChange={event => setUsername(event.target.value)} placeholder="请输入用户名" />
          </div>
          <div>
            <label htmlFor="login-password" className="block text-xs font-medium text-muted mb-1.5">密码</label>
            <div className="relative">
              <input id="login-password" name="password" autoComplete="current-password"
                className="pr-11" type={showPassword ? 'text' : 'password'} value={password}
                onChange={event => setPassword(event.target.value)} placeholder="请输入密码" />
              <button type="button" aria-label={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-0 inset-y-0 px-3 text-muted hover:text-primary"
                onClick={() => setShowPassword(value => !value)}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <Button
            theme="primary"
            block
            size="large"
            loading={loading}
            type="submit"
            className="!rounded-lg !h-11 !text-base !font-medium"
          >
            登 录
          </Button>
        </div>
      </form>
      <footer className="text-xs text-muted">© {new Date().getFullYear()} 鸿城 · 租赁综合管理系统</footer>
    </main>
  );
}
