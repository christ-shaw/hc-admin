// Both the popup and the background upload page share this extension's SDK session.
let app,auth;
export function messageOf(error) {
  const detail=error?.error_description || error?.message?.error_description || error?.error?.message || error?.message || error?.error || error;
  const message=typeof detail==='string' ? detail : 'hc-admin 账号请求失败';
  if (/invalid_username_or_password|invalid password|user not found|invalid username or password/i.test(message)) return '用户名或密码有误';
  return message;
}

async function account(fallback) {
  const state=await auth.getLoginState();
  if (!state) return null;
  let user=await auth.getCurrentUser(false);
  if (!user?.uid && !user?.sub) {
    user=state.user || state.data?.user;
    await user?.checkLocalInfoAsync?.();
  }
  const uid=user?.uid || user?.sub;
  if (!uid || user.is_anonymous || user.isAnonymous===true) return null;
  const username=user.username || user.userName || user.nickName || user.name ||
    (fallback?.uid===uid ? fallback.username : '') || uid;
  return {uid,username};
}

export async function handle(command) {
  if (!app) {
    app=cloudbase.init({env:'cloud1-8gvbotkt966e5e19'});
    auth=app.auth({persistence:'local'});
  }
  if (command.action==='login') {
    const result=await auth.signInWithUsernameAndPassword(command.username,command.password);
    if (result?.error) throw result.error;
    const user=await account();
    if (!user) throw Error('无法取得登录账号，请重新登录');
    if (user.username===user.uid) user.username=command.username;
    return {account:user};
  }
  if (command.action==='logout') {
    try {
      const result=await auth.signOut();
      if (result?.error) throw result.error;
    } catch (error) {
      // This SDK's token revocation reads credentials.scope before checking for null.
      // Its sign-out request form also clears the local SDK session and user cache.
      if (!messageOf(error).includes("Cannot read properties of null (reading 'scope')")) throw error;
      const result=await auth.signOut({});
      if (result?.error) throw result.error;
    }
    return {account:null};
  }
  const user=await account(command.expected);
  if (command.action==='restore') return {account:user};
  if (command.action!=='sync') throw Error('未知钱包操作');
  if (!user || user.uid!==command.expected?.uid) return {expired:true};
  const {result}=await app.callFunction({name:'managePaijitangWallet',data:command.body});
  return {receipt:result};
}
