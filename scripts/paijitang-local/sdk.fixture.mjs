import {writeFile} from 'node:fs/promises';
import path from 'node:path';

// Installed only in a temporary copy. Each upload page restores the same
// test session established by the popup.
export function installTestSdk(ext) {
  return writeFile(path.join(ext,'vendor','cloudbase.full.js'),`
    const current=()=>JSON.parse(localStorage.getItem('fixture-user'));
    const auth={
      async signInWithUsernameAndPassword(username,password) {
        if (username!=='tester' || password!=='test-only') throw Error('invalid_username_or_password');
        const user={uid:'test-uid',username};
        localStorage.setItem('fixture-user',JSON.stringify(user));
        return {user};
      },
      async getLoginState(){return current() ? {user:current()} : null;},
      async getCurrentUser(){return current();},
      async signOut(){localStorage.removeItem('fixture-user');}
    };
    globalThis.cloudbase={init(){return {
      auth:()=>auth,
      async callFunction({name,data}){
        if(name==='managePaijitangWallet' && current() && data.view==='movement' && data.action==='confirmedFiles') {
          const confirmed=JSON.parse(localStorage.getItem('fixture-confirmed') || '{}');
          return {result:{success:true,company:data.company,hashes:data.hashes.filter(h=>confirmed[data.company]?.includes(h))}};
        }
        if(name!=='managePaijitangWallet' || !current() || data.view!=='movement' || data.action!=='sync')
          throw Error('unexpected wallet invocation');
        const calls=JSON.parse(localStorage.getItem('fixture-calls') || '[]');
        calls.push(data);
        localStorage.setItem('fixture-calls',JSON.stringify(calls));
        return {result:{success:localStorage.getItem('fixture-accept')==='yes',company:data.company}};
      }
    };}};
  `);
}
