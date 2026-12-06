import {readFile} from 'node:fs/promises';
export const officialPage='https://hc-admin-4s3.pages.dev/wallet-connect/';

export async function serveOfficialPage(ctx) {
  await ctx.route(officialPage+'*',async route=>{
    const name=new URL(route.request().url()).pathname.split('/').pop() || 'index.html';
    const type={'index.html':'text/html','wallet.js':'text/javascript','wallet.css':'text/css'}[name];
    if (!type) return route.abort();
    const body=await readFile(new URL('../../public/wallet-connect/'+name,import.meta.url));
    return route.fulfill({contentType:type+'; charset=utf-8',body});
  });
}
