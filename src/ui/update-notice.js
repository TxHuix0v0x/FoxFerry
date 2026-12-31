'use strict';
class UpdateNotice {
  constructor({request,installRequest,isSettings,document:doc=globalThis.document,now=Date.now,setTimer=(fn,delay)=>setTimeout(fn,delay),clearTimer=id=>clearTimeout(id)}) { Object.assign(this,{request,installRequest,isSettings,doc,now,setTimer,clearTimer});this.token=0;this.busy=false;this.installing=false;this.result=null;this.remaining=0;this.held={};this.banner=false;this.dismissed=null; }
  leave(){this.token++;this.clearTimer(this.timer);this.timer=null;this.busy=false;this.installing=false;this.result=null;this.remaining=0;this.held={};this.banner=false;this.paint();}
  paint(){
    const doc=this.doc; if(!doc)return;
    const box=doc.getElementById('update-result'),button=doc.getElementById('updates-button');
    if(button){button.disabled=this.busy;button.setAttribute('aria-busy',String(this.busy));button.classList?.toggle('has-update',this.result?.status==='update');}
    if(box){
      box.hidden=!this.result;
      doc.getElementById('update-text').textContent=this.result?.message||'';
      const update=this.result?.status==='update';
      const install=doc.getElementById('update-install-button');
      if(install){install.hidden=!update||this.result?.downloadable===false;install.disabled=this.busy;}
      doc.getElementById('release-button').hidden=!update||this.installing;
    }
    const banner=doc.getElementById('update-banner');
    if(banner){
      const show=this.banner&&!!this.result&&!['checking','current'].includes(this.result.status);
      banner.hidden=!show;
      if(show){
        const text=doc.getElementById('update-banner-text'); if(text)text.textContent=this.result.message||'';
        const update=this.result.status==='update';
        const install=doc.getElementById('update-banner-install'); if(install){install.hidden=!update||this.result.downloadable===false;install.disabled=this.busy;}
        const release=doc.getElementById('update-banner-release'); if(release)release.hidden=!update||this.installing;
        const later=doc.getElementById('update-banner-later'); if(later)later.disabled=this.installing;
      }
    }
  }
  background(result){if(result?.status!=='update'||!result.latest||result.latest===this.dismissed)return;this.result=result;this.banner=true;this.paint();}
  later(){if(!this.result||this.installing)return;this.dismissed=this.result.latest;this.banner=false;this.paint();}
  hold(kind,value){this.pause();this.held[kind]=value;this.resume();}
  pause(){if(this.timer){this.remaining=Math.max(0,this.remaining-(this.now()-this.started));this.clearTimer(this.timer);this.timer=null;}}
  resume(){if(!this.result||Object.values(this.held).some(Boolean))return;if(!this.remaining){if(!['checking','update','installing'].includes(this.result.status))this.leave();return;}this.started=this.now();this.timer=this.setTimer(()=>this.leave(),this.remaining);}
  async check(){if(this.busy||!this.isSettings())return;this.leave();const token=this.token;this.busy=true;this.result={status:'checking',message:'正在检查更新…'};this.paint();let result;try{result=await this.request();}catch(error){result={status:'error',message:'检查失败：'+error.message};}if(token!==this.token)return;if(!this.isSettings()){this.busy=false;this.result=null;this.paint();return;}this.busy=false;this.result=result;this.remaining=result.status==='update'?0:result.status==='error'?8000:5000;const box=this.doc?.getElementById('update-result');this.held={hover:!!box?.matches(':hover'),focus:!!box?.contains(this.doc?.activeElement)};this.paint();this.resume();}
  progress(value){if(!this.installing)return;const received=Number(value?.received)||0,total=Number(value?.total)||0;const message=total?`正在下载更新… ${Math.min(99,Math.floor(received/total*100))}%`:`正在下载更新… ${(received/1048576).toFixed(1)} MB`;this.result={status:'installing',message};this.paint();}
  async startUpdate(){
    if(this.busy)return;
    const token=this.token;this.busy=true;this.installing=true;this.result={status:'installing',message:'正在下载更新…'};this.paint();
    try{const value=await this.installRequest();if(token===this.token&&value?.started){this.result={status:'installing',message:'安装程序已打开，FoxFerry 即将退出…'};this.paint();}}
    catch(error){if(token===this.token)this.result={status:'error',message:'更新失败：'+error.message};}
    finally{if(token===this.token){this.busy=false;this.installing=false;this.paint();}}
  }
}
if(typeof module!=='undefined')module.exports={UpdateNotice};
