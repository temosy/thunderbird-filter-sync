const out=document.querySelector('output'),field=document.querySelector('input'),btn=document.querySelector('button');
async function refresh(){
 const {status,code}=await browser.storage.local.get(['status','code']);
 out.textContent=status||'初回設定が必要です。親機のコードを入力してください。';
 field.placeholder=code?'登録済み（変更するときだけ入力）':'32文字';
 btn.textContent=code?'今すぐ同期':'接続して同期';
}
document.querySelector('form').onsubmit=async e=>{
 e.preventDefault();btn.disabled=true;out.textContent='同期中…';
 try{out.textContent=await browser.runtime.sendMessage({code:field.value.trim()});field.value=''}
 catch(e){out.textContent=e.message}
 finally{btn.disabled=false}
};
browser.storage.onChanged.addListener(refresh);
refresh();
