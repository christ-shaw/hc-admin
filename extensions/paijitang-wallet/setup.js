import {archiveHandle,archiveName} from './archive.js';
document.querySelector('#choose').onclick=async()=>{
  const state=document.querySelector('#state');
  state.removeAttribute('data-error');
  try {
    const dir=await window.showDirectoryPicker({id:'pjt-archive',startIn:'downloads',mode:'read'});
    if (dir.name!==archiveName) throw Error('请选择默认下载目录中的「拍机堂对账」子文件夹');
    await archiveHandle(dir);
    state.textContent='目录已授权。回到扩展，核对当前公司后点击立即采集。';
  } catch(e){
    state.setAttribute('data-error','');
    state.textContent=e.message;
  }
};
