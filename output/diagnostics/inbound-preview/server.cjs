const path=require('node:path');
(async()=>{
const {createServer}=await import('vite');
const react=(await import('@vitejs/plugin-react')).default;
const root=path.resolve(__dirname,'../../..');
const server=await createServer({configFile:false,root,cacheDir:'/tmp/hc-inbound-search-vite',plugins:[react()],resolve:{alias:[{find:/^(?:\.\.\/)+(?:lib\/cloudbase|hooks\/useLogs|hooks\/useStorage|contexts\/DictionaryContext|contexts\/TabWorkspaceContext|components\/RecordDetail|components\/RecordEdit|components\/RecordExportDialog)$/,replacement:path.join(__dirname,'mock.tsx')}]},optimizeDeps:{entries:['output/diagnostics/inbound-preview/index.html']},server:{host:'127.0.0.1',port:5193,strictPort:true}});
await server.listen(); console.log('http://127.0.0.1:5193/output/diagnostics/inbound-preview/index.html');
})();
