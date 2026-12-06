import {handle,messageOf} from './sdk-account.js';
const port=chrome.runtime.connect({name:'wallet-sdk'});
port.onMessage.addListener(command=>{
  navigator.locks.request('wallet-account',()=>handle(command)).then(result=>port.postMessage(result),error=>port.postMessage({error:messageOf(error)}));
});
