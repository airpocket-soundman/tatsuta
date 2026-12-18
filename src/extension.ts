import { mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { createApp } from './server.ts';

const args=process.argv.slice(2);
if(args[0]!=='serve'||args[1]!=='--workspace'||!args[2]||args.length!==3)throw Error('Usage: tatsuta-extension serve --workspace <path>');
const workspace=resolve(args[2]);
const token=process.env.XANGI_EXTENSION_AUTH_TOKEN;
if(!token)throw Error('XANGI_EXTENSION_AUTH_TOKEN is required');
const host=process.env.XANGI_EXTENSION_HOST_URL||process.env.XANGI_URL;
if(!host)throw Error('xangi Web Chatを有効にするかXANGI_URLを設定してください');
const path=process.env.DB_PATH||join(workspace,'.tatsuta','workers.sqlite');
mkdirSync(dirname(path),{recursive:true});
process.env.REPOSITORY_ROOT??=workspace;
process.env.TERMINAL_CWD??=workspace;
const app=createApp(path,host,{authToken:token,extension:true,memory:process.env.MEMORY_EXTRACTION!=='off'});
app.server.listen(0,'127.0.0.1',()=>{
  const address=app.server.address();if(!address||typeof address==='string')throw Error('HTTP binding failed');
  console.log(JSON.stringify({schemaVersion:2,event:'ready',id:'tatsuta',baseUrl:`http://127.0.0.1:${address.port}`,workspace}));
});
let stopping=false;
async function stop(){if(stopping)return;stopping=true;app.terminal.close();await app.browser.close().catch(()=>{});app.server.closeAllConnections();await new Promise<void>(done=>app.server.close(()=>done()));app.registry.db.close();}
process.stdin.resume();
process.stdin.once('end',()=>void stop());
process.once('SIGTERM',()=>void stop());
process.once('SIGINT',()=>void stop());
