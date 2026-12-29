#!/usr/bin/env node
const {manifest:reports,main}=require('./initialize-zanchen-schema.cjs');
const manifest={...reports,zanchen_collector_runs:[]};
for(const name of ['ingest','finance']) {
  for(const [table,indexes] of Object.entries(require('./initialize-zanchen-'+name+'.cjs').manifest))
    (manifest[table]??=[]).push(...indexes);
}
if(Object.keys(manifest).some(name=>!/^zanchen_(finance|collector|calc|raw|ingest)_/.test(name)))
  throw Error('Unexpected production table');
module.exports={manifest};
if(require.main===module) main(manifest).catch(e=>{console.error(e.message);process.exitCode=1;});
