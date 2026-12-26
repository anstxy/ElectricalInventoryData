(() => {
"use strict";
const $ = id => document.getElementById(id);
const cfg = window.INVENTORY_CONFIG || {};
let inventory = {version:1,items:[]}, inventorySha=null;
const settings = {owner:cfg.owner||"",repo:cfg.repo||"",branch:cfg.branch||"main",dataFile:cfg.dataFile||"inventory.json"};
let editingPhotos=[], newPhotoFiles=[];
const workerBase = () => String(cfg.workerUrl||"").replace(/\/+$/,"");
const apiBase = () => `${workerBase()}/api/contents/`;
const headers = () => ({Accept:"application/vnd.github+json"});
const encodePath = p => p.split("/").map(encodeURIComponent).join("/");
// 图片统一通过 Worker 读取，兼容旧数据中保存的 raw.githubusercontent.com 地址。
const photoSrc = photo => photo?.path ? `${apiBase()}${encodePath(photo.path)}` : (photo?.url || "");
const b64ToBytes = b64 => Uint8Array.from(atob(b64.replace(/\n/g,"")),c=>c.charCodeAt(0));
const bytesToB64 = bytes => {let s=""; for(let i=0;i<bytes.length;i+=0x8000)s+=String.fromCharCode(...bytes.subarray(i,i+0x8000));return btoa(s)};
const safeName = n => n.normalize("NFKD").replace(/[^\w.-]+/g,"_").replace(/^_+|_+$/g,"").slice(-70)||"photo";
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`);
function setMessage(text,error=false){$("message").textContent=text;$("message").className="message"+(error?" error":"");}
function setAdminUI(){
  $("addBtn").hidden = false;
  $("connection").textContent = "开放编辑模式";
  $("connection").style.color = "#86efac";
}
async function request(path,opts={}){const r=await fetch(apiBase()+encodePath(path),{...opts,headers:{...headers(),...(opts.headers||{})}});let data=null;try{data=await r.json()}catch{}if(!r.ok){const e=new Error(data?.message||`数据服务请求失败：${r.status}`);e.status=r.status;throw e;}return data;}
async function readInventory(){
  if(!cfg.workerUrl){throw new Error("请先在 config.js 中填写 Cloudflare Worker 地址。");}
  const r=await fetch(apiBase()+encodePath(settings.dataFile),{headers:headers(),cache:"no-store"});
  if(!r.ok)throw new Error(r.status===404?"没有找到 inventory.json，请先在数据仓库创建该文件。":`读取库存失败：${r.status}`);
  const data=await r.json();inventorySha=data.sha;
  const parsed=JSON.parse(new TextDecoder().decode(b64ToBytes(data.content)));
  inventory={version:1,items:Array.isArray(parsed.items)?parsed.items:[]};
  render();
}
function render(){
  const q=$("searchInput").value.trim().toLowerCase(), typ=$("typeFilter").value;
  const types=[...new Set(inventory.items.map(x=>x.type).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh-CN"));
  const old=$("typeFilter").value;$("typeFilter").innerHTML='<option value="">全部类型</option>'+types.map(t=>`<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join("");$("typeFilter").value=types.includes(old)?old:"";
  const filtered=inventory.items.filter(x=>(!$("typeFilter").value||x.type===$("typeFilter").value)&&(!q||[x.type,x.brand,x.model,x.notes].join(" ").toLowerCase().includes(q)));
  $("itemCount").textContent=inventory.items.length;$("stockCount").textContent=inventory.items.reduce((s,x)=>s+(Number(x.quantity)||0),0);
  $("inventoryGrid").innerHTML=filtered.map(itemCard).join("");$("emptyState").hidden=filtered.length!==0;
  setAdminUI();
}
function escapeHtml(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function itemCard(x){
 const first=x.photos?.[0] ? photoSrc(x.photos[0]) : "";const low=Number(x.quantity||0)<=Number(x.threshold||0);
 return `<article class="item-card"><div class="item-image">${first?`<img src="${escapeHtml(first)}" alt="${escapeHtml(x.type)}" loading="lazy">`:'<span class="no-image">▧</span>'}${(x.photos?.length||0)>1?`<span class="photo-count">${x.photos.length} 张照片</span>`:""}</div><div class="item-content"><div class="item-type">${escapeHtml(x.type||"未分类")}</div><h3>${escapeHtml(x.model||"未填写型号")}</h3><div class="item-meta"><div>品牌<b>${escapeHtml(x.brand||"未填写")}</b></div><div>编号<b>${escapeHtml(x.id)}</b></div></div><div class="quantity"><strong>${Number(x.quantity)||0}</strong><span>件库存</span>${low&&x.threshold!==""?'<span class="low-stock">库存偏低</span>':""}</div>${x.notes?`<p class="notes">${escapeHtml(x.notes)}</p>`:""}<div class="card-actions"><button class="btn btn-secondary" data-edit="${escapeHtml(x.id)}">编辑</button><button class="btn btn-danger" data-delete="${escapeHtml(x.id)}">删除</button></div></div></article>`;
}
async function saveContent(path,bytes,message,sha=null){
 const body={message,content:bytesToB64(bytes),branch:settings.branch};if(sha)body.sha=sha;
 return request(path,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
}
async function getFileSha(path){try{return (await request(path)).sha}catch(e){if(e.status===404)return null;throw e;}}
async function deleteFile(path){const sha=await getFileSha(path);if(!sha)return;await request(path,{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({message:`Delete inventory image ${path}`,sha,branch:settings.branch})});}
async function commitInventory(){
 const latest=await request(settings.dataFile);if(inventorySha&&latest.sha!==inventorySha)throw new Error("库存数据已被其他操作修改。请先刷新页面，再重新进行编辑，避免覆盖他人的修改。");
 const currentBytes=b64ToBytes(latest.content), backupPath=`backups/inventory-${new Date().toISOString().replace(/[:.]/g,"-")}.json`;
 await saveContent(backupPath,currentBytes,"Backup inventory before update");
 const bytes=new TextEncoder().encode(JSON.stringify({version:1,updatedAt:new Date().toISOString(),items:inventory.items},null,2));
 const saved=await saveContent(settings.dataFile,bytes,"Update electrical inventory",latest.sha);inventorySha=saved.content.sha;
}
async function uploadPhoto(file,itemId){
 if(file.size>8*1024*1024)throw new Error(`照片 ${file.name} 超过 8 MB。请选用较小的原始文件；系统不会压缩照片。`);
 const path=`images/${itemId}/${uid()}-${safeName(file.name)}`;
 const bytes=new Uint8Array(await file.arrayBuffer());
 await saveContent(path,bytes,`Upload original photo for ${itemId}`);
 return {name:file.name,path,url:`${apiBase()}${encodePath(path)}`};
}
function openItem(item=null){
 $("itemDialogTitle").textContent=item?"编辑元件":"添加元件";$("editId").value=item?.id||"";
 $("itemType").value=item?.type||"";$("itemBrand").value=item?.brand||"";$("itemModel").value=item?.model||"";
 $("itemQuantity").value=item?.quantity??0;$("itemThreshold").value=item?.threshold??"";$("itemNotes").value=item?.notes||"";
 $("itemPhotos").value="";newPhotoFiles=[];editingPhotos=(item?.photos||[]).map(p=>({...p}));renderPhotoPreview();$("itemStatus").textContent="";$("itemDialog").showModal();
}
function renderPhotoPreview(){
 $("photoPreview").innerHTML=editingPhotos.map((p,i)=>`<div class="photo-tile"><img src="${escapeHtml(photoSrc(p))}"><button type="button" data-remove-photo="${i}" aria-label="移除照片">×</button></div>`).join("")+
 newPhotoFiles.map((f,i)=>`<div class="photo-tile"><img src="${URL.createObjectURL(f)}"><button type="button" data-remove-new="${i}" aria-label="移除新照片">×</button></div>`).join("");
}
async function saveItem(){
 const type=$("itemType").value.trim();if(!type){$("itemType").focus();return;}
 const id=$("editId").value||uid();const old=inventory.items.find(x=>x.id===id);
 const item={id,type,brand:$("itemBrand").value.trim(),model:$("itemModel").value.trim(),quantity:Number($("itemQuantity").value)||0,threshold:$("itemThreshold").value===""?"":Number($("itemThreshold").value),notes:$("itemNotes").value.trim(),photos:editingPhotos};
 $("saveItemBtn").disabled=true;$("itemStatus").textContent="正在上传原始照片并保存数据，请勿关闭窗口…";
 try{
  for(const f of newPhotoFiles)item.photos.push(await uploadPhoto(f,id));
  if(old)inventory.items=inventory.items.map(x=>x.id===id?item:x);else inventory.items.unshift(item);
  await commitInventory();$("itemDialog").close();render();setMessage("库存已保存到 GitHub。");
 }catch(e){$("itemStatus").textContent=e.message;setMessage(e.message,true);}
 finally{$("saveItemBtn").disabled=false;}
}
async function removeItem(id){
 const item=inventory.items.find(x=>x.id===id);if(!item||!confirm(`确定删除「${item.model||item.type}」吗？此操作会从库存列表中移除该元件。`))return;
 try{inventory.items=inventory.items.filter(x=>x.id!==id);await commitInventory();render();setMessage("元件已删除。照片文件保留在仓库中，可通过历史版本恢复。");}
 catch(e){setMessage(e.message,true);await readInventory().catch(()=>{});}
}
async function exportBackup(){
 if(!window.JSZip){setMessage("备份组件加载失败，请检查网络后重试。",true);return;}
 const zip=new JSZip();zip.file("inventory.json",JSON.stringify(inventory,null,2));const folder=zip.folder("images");
 try{
  for(const item of inventory.items)for(const photo of item.photos||[]){
   const r=await fetch(photoSrc(photo));if(!r.ok)throw new Error(`下载照片失败：${photo.name}`);
   folder.file(`${item.id}/${photo.name}`,await r.blob());
  }
  const blob=await zip.generateAsync({type:"blob"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=`电气元件库存备份-${new Date().toISOString().slice(0,10)}.zip`;a.click();URL.revokeObjectURL(a.href);setMessage("备份文件已生成。");
 }catch(e){setMessage(`导出失败：${e.message}`,true);}
}
async function init(){
 if(!cfg.workerUrl){
   setMessage("尚未配置 Cloudflare Worker 地址。请在 config.js 中填写 workerUrl。", true);
 }
 $("addBtn").onclick=()=>openItem();$("refreshBtn").onclick=()=>readInventory().then(()=>setMessage("库存已刷新。")).catch(e=>setMessage(e.message,true));
 $("exportBtn").onclick=exportBackup;$("searchInput").oninput=render;$("typeFilter").onchange=render;
 $("inventoryGrid").addEventListener("click",e=>{const edit=e.target.closest("[data-edit]"),del=e.target.closest("[data-delete]");if(edit)openItem(inventory.items.find(x=>x.id===edit.dataset.edit));if(del)removeItem(del.dataset.delete);});
 $("saveItemBtn").onclick=saveItem;$("cancelItemBtn").onclick=()=>$("itemDialog").close();
 $("itemPhotos").onchange=e=>{newPhotoFiles.push(...Array.from(e.target.files||[]));e.target.value="";renderPhotoPreview();};
 $("photoPreview").addEventListener("click",e=>{const old=e.target.closest("[data-remove-photo]"),fresh=e.target.closest("[data-remove-new]");if(old){editingPhotos.splice(Number(old.dataset.removePhoto),1);renderPhotoPreview();}if(fresh){newPhotoFiles.splice(Number(fresh.dataset.removeNew),1);renderPhotoPreview();}});
 setAdminUI();
 try{await readInventory();setMessage("库存加载完成。");}
 catch(e){setMessage(e.message,true);$("emptyState").hidden=false;}
}
init();
})();