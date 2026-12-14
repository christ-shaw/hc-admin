const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, requireModule, globals = {}) {
 const module = { exports: {} };
 const input = fs.readFileSync(file, 'utf8').replaceAll('import.meta.env.', 'testEnv.');
 const source = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText;
 vm.runInNewContext(source, { module, exports: module.exports, require: requireModule, navigator: { userAgent: 'test' }, testEnv: {}, ...globals });
 return module.exports;
}
const errors = load('src/utils/loginErrors.ts', () => {});
test('读取会话资料和处理过期权限请求都不会触发新一轮远程资料刷新', async () => {
 const user = { id: 'test-user' };
 const events = [];
 let signOuts = 0;
 const auth = {
  getSession: async () => ({ data: { session: { user } } }),
  signOut: async () => { signOuts++; },
 };
 const app = { auth: () => auth, callFunction: async () => ({ result: { code: 'AUTH_EXPIRED' } }) };
 const cloud = load('src/lib/cloudbase.ts', () => ({ default: { init: () => app } }), {
  window: { dispatchEvent: event => events.push(event.type) },
  CustomEvent: class { constructor(type) { this.type = type; } },
 });
 assert.equal(await cloud.getCurrentUser(), user);
 await cloud.callFunction('getUserRole');
 await new Promise(resolve => setImmediate(resolve));
 assert.equal(signOuts, 1);
 assert.deepEqual(events, [cloud.AUTH_EXPIRED_EVENT]);
});
test('网络错误不误报密码错误，未知错误不泄露原始响应', () => {
 for (const error of [new Error('Failed to fetch'), {code:'NETWORK_ERROR'}, {message:'请求在15s内未完成，已中断'}, {error:'timeout'}]) {
  assert.match(errors.loginErrorMessage(error), /连接失败或请求超时/);
 }
 assert.match(errors.loginErrorMessage({code:'invalid_username_or_password'}), /用户名或密码错误/);
 assert.match(errors.loginErrorMessage({category:'INVALID_CREDENTIALS'}), /用户名或密码错误/);
 assert.match(errors.loginErrorMessage({code:'provider_not_enabled'}), /联系管理员/);
 assert.match(errors.loginErrorMessage({code:'too_many_requests'}), /频繁/);
 assert.equal(errors.loginErrorMessage({message:'private token value'}).includes('private'), false);
});
function page(signIn, refreshPermissions = async () => true, from) {
 const slots = [], messages = [], navigations = [], requests = [];
 let cursor = 0, tree;
 const node = (type, props) => ({type,props});
 const { Login } = load('src/pages/Login.tsx', id => {
  if(id === 'react/jsx-runtime') return {jsx:node,jsxs:node};
  if(id === 'react') return {
   useState(initial) { const i=cursor++; if(!(i in slots)) slots[i]=initial; return [slots[i], value=>{slots[i]=value}]; },
   useRef(initial) { const i=cursor++; return slots[i] ||= {current:initial}; }
  };
  if(id === 'tdesign-react') return {Input:'input',Button:'button', MessagePlugin: Object.fromEntries(['warning','error','success'].map(key=>[key,message=>messages.push({key,message})]))};
  if(id === 'lucide-react') return {Package:'icon'};
  if(id === 'react-router-dom') return {useNavigate:()=> (...args)=>navigations.push(args),useLocation:()=>({state:{from}})};
  if(id === '../contexts/PermissionContext') return {usePermission:()=>({refreshPermissions})};
  if(id === '../utils/loginErrors') return errors;
  if(id === '../lib/cloudbase') return {signIn,callFunction:async(name,payload)=>{requests.push({name,payload})},getCurrentPermissionUserPayload:async()=>null};
  throw Error(id);
 });
 const render = () => {cursor=0;tree=Login();};
 const nodes = (type, root=tree) => {
  if(!root || typeof root!=='object') return [];
  if(Array.isArray(root)) return root.flatMap(item=>nodes(type,item));
  return [...(root.type===type?[root]:[]),...nodes(type,root.props?.children ?? null)];
 };
 render();
 const inputs=nodes('input');
 assert.equal(inputs[0].props.autoComplete,'username');
 assert.equal(inputs[1].props.autoComplete,'current-password');
 assert.deepEqual(nodes('label').map(n=>n.props.htmlFor),inputs.map(n=>n.props.id));
 inputs[0].props.onChange({target:{value:'test'}});
 inputs[1].props.onChange({target:{value:'test-only'}});
 render();
 const submitButton=()=>nodes('button').find(n=>n.props.type==='submit');
 assert.ok(submitButton());
 assert.equal(submitButton().props.onClick, undefined);
 return {messages,navigations,requests,submit:()=>nodes('form')[0].props.onSubmit({preventDefault(){}}), loading:()=>{render();return submitButton().props.loading}};
}
test('SDK 返回网络错误或抛出异常后都恢复登录按钮，允许重试', async()=>{
 for(const rejected of [false,true]) {
  let calls=0;
  const ui=page(async()=>{calls++; if(rejected) throw Error('network error'); return {error:{code:'NETWORK_ERROR'}};});
  await ui.submit(); assert.equal(ui.loading(),false); assert.equal(ui.navigations.length,0);
  assert.match(ui.messages[0].message,/连接失败/);
  assert.match(ui.requests[0].payload.data.failReason,/连接失败/);
  await ui.submit(); assert.equal(calls,2);
 }
});
test('登录期间重复提交只发一次请求，成功后才跳转', async()=>{
 let resolve, calls=0;
 const pending=new Promise(yes=>{resolve=yes});
 const ui=page(()=>{calls++; return pending});
 const first=ui.submit(); assert.equal(ui.loading(),true);
 await ui.submit(); assert.equal(calls,1);
 resolve({error:null}); await first;
 assert.equal(ui.loading(),false); assert.equal(ui.navigations.length,1);
 assert.equal(ui.messages[0].key,'success');
});
test('会话或权限加载失败时不提示成功，可重试进入后台', async () => {
 let ready = false;
 const ui = page(async () => ({error: null}), async () => ready);
 await ui.submit();
 assert.deepEqual(ui.messages.map(item => item.key), ['error']);
 assert.equal(ui.navigations.length, 0);
 assert.equal(ui.loading(), false);
 ready = true;
 await ui.submit();
 assert.equal(ui.navigations.length, 1);
 assert.equal(ui.navigations[0][0].pathname, '/');
});

test('登录保留订单查询参数，禁止循环回跳并标识首页恢复', async () => {
 for (const pathname of ['/orders','/login','/forbidden','/','/invoices']) {
  const ui=page(async()=>({error:null}),undefined,{pathname,search:'?orderId=A'});
  await ui.submit();
  const [path,options]=ui.navigations[0];
  assert.equal(path.pathname,['/login','/forbidden'].includes(pathname)?'/':pathname);
  assert.equal(path.search,pathname==='/orders'?'?orderId=A':'');
  assert.equal(options.replace,true);
  assert.equal(options.state.restoreWorkspace,path.pathname==='/');
 }
});

test('密码错误可修改后重新提交', async () => {
 let attempts=0;
 const ui=page(async()=>({error:attempts++ ? null : {code:'invalid_username_or_password'}}));
 await ui.submit();
 assert.match(ui.messages[0].message,/用户名或密码错误/);
 assert.equal(ui.loading(),false);
 await ui.submit();
 assert.equal(attempts,2);
 assert.equal(ui.navigations.length,1);
});

test('登录前发起的请求延迟返回过期错误，不会清除新会话', async () => {
 let finishRequest;
 const pending = new Promise(resolve => { finishRequest = resolve; });
 const auth = {
  signInWithPassword: async () => ({error: null}),
  signOut: async () => { assert.fail('不应退出新会话'); },
 };
 const app = {auth: () => auth, callFunction: () => pending};
 const cloud = load('src/lib/cloudbase.ts', () => ({default: {init: () => app}}));
 const oldRequest = cloud.callFunction('getUserRole');
 await cloud.signIn('test', 'test-only');
 finishRequest({result: {code: 'AUTH_EXPIRED'}});
 await oldRequest;
});

test('上一个失效会话清理完成后才开始新登录', async () => {
 let finishCleanup;
 const events = [];
 const auth = {
  signOut: () => new Promise(resolve => { finishCleanup = resolve; }),
  signInWithPassword: async () => { events.push('signIn'); return {error: null}; },
 };
 const app = {auth: () => auth, callFunction: async () => ({result: {code: 'AUTH_EXPIRED'}})};
 const cloud = load('src/lib/cloudbase.ts', () => ({default: {init: () => app}}), {
  window: {dispatchEvent: event => events.push(event.type)},
  CustomEvent: class { constructor(type) { this.type = type; } },
 });
 await cloud.callFunction('getUserRole');
 const newLogin = cloud.signIn('test', 'test-only');
 await new Promise(resolve => setImmediate(resolve));
 assert.deepEqual(events, [cloud.AUTH_EXPIRED_EVENT]);
 finishCleanup();
 await newLogin;
 assert.deepEqual(events, [cloud.AUTH_EXPIRED_EVENT, 'signIn']);
});

test('后台登录日志的认证失败不会清除已登录会话', async () => {
 const events = [];
 const auth = { signOut: async () => { assert.fail('日志失败不能退出会话'); } };
 const app = { auth: () => auth, callFunction: async () => ({ result: { code: 'AUTH_EXPIRED' } }) };
 const cloud = load('src/lib/cloudbase.ts', () => ({ default: { init: () => app } }), {
  window: { location: { hash: '#/orders', pathname: '/' }, dispatchEvent: event => events.push(event.type) },
  CustomEvent: class { constructor(type) { this.type = type; } },
 });
 await cloud.callFunction('manageLoginLogs');
 assert.equal(events.length, 0);
});
test('当前会话确实过期时仍会退出；并行失败只处理一次', async () => {
 let signOuts = 0;
 const events = [];
 const auth = { signOut: async () => { signOuts++; } };
 const app = { auth: () => auth, callFunction: async () => ({ result: { code: 'AUTH_EXPIRED' } }) };
 const cloud = load('src/lib/cloudbase.ts', () => ({ default: { init: () => app } }), {
  window: { location: { hash: '#/orders', pathname: '/' }, dispatchEvent: event => events.push(event.type) },
  CustomEvent: class { constructor(type) { this.type = type; } },
 });
 await Promise.all([cloud.callFunction('queryOrders'), cloud.callFunction('getUserRole')]);
 assert.equal(signOuts, 1); assert.deepEqual(events, [cloud.AUTH_EXPIRED_EVENT]);
});
test('登录进行中返回的旧会话过期响应不能触发登出', async () => {
 let resolveLogin, resolveRequest;
 const auth = { signInWithPassword: () => new Promise(resolve => { resolveLogin = resolve; }), signOut: async () => { assert.fail('旧错误不能退出新会话'); } };
 const app = { auth: () => auth, callFunction: () => new Promise(resolve => { resolveRequest = resolve; }) };
 const cloud = load('src/lib/cloudbase.ts', () => ({ default: { init: () => app } }));
 const oldRequest = cloud.callFunction('queryOrders');
 const login = cloud.signIn('test-user', 'test-only');
 await new Promise(resolve => setImmediate(resolve));
 resolveRequest({ result: { code: 'AUTH_EXPIRED' } }); await oldRequest;
 resolveLogin({ error: null }); await login;
});

test('顺丰凭证过期、权限不足和成功数据中的错误文本均不会触发退出或额外校验', async () => {
 const calls = [];
 const app = {
  auth: () => ({ signOut: async () => assert.fail('会话应保留') }),
  callFunction: async ({name, data}) => { calls.push(name); return { result: data }; },
 };
 const cloud = load('src/lib/cloudbase.ts', () => ({default:{init:()=>app}}));
 for (const data of [{code:'SF_TOKEN_EXPIRED', message:'顺丰 token expired'}, {code:'PERMISSION_DENIED'}, {success:true,data:{code:'LOGIN_REQUIRED'}}]) {
  assert.equal(await cloud.callFunction('manageSfPluginPrint', data), data);
 }
 assert.deepEqual(calls, Array(3).fill('manageSfPluginPrint'));
});

test('业务接口误报登录失效时合并会话复核，复核失败不强退，确认过期只退出一次', async () => {
 const events = [];
 let checks = 0, signOuts = 0, mode = 'valid';
 const app = {
  auth: () => ({signOut:async()=>{signOuts++;}}),
  callFunction: async ({name}) => {
   if (name === 'getUserRole') {
    checks++;
    if (mode === 'offline') throw new Error('network error');
    if (mode === 'valid') return {result:{success:true,status:'ready'}};
   }
   return {result:{success:false,code:'LOGIN_REQUIRED'}};
  },
 };
 const cloud = load('src/lib/cloudbase.ts', () => ({default:{init:()=>app}}), {
  window:{dispatchEvent:event=>events.push(event.type)},
  CustomEvent:class { constructor(type){this.type=type;} },
 });
 for (mode of ['valid','offline','expired']) {
  const results = await Promise.all(['getOperationLogs','getShops'].map(name=>cloud.callFunction(name)));
  assert.ok(results.every(result=>result.code==='LOGIN_REQUIRED'));
  assert.equal(signOuts,mode==='expired'?1:0);
 }
 assert.equal(checks,3);
 assert.deepEqual(events,[cloud.AUTH_EXPIRED_EVENT]);
});
