/** Matching runs outside the UI thread, with a hard timeout and no generated code execution. */
export function testAgentRegex({ pattern, flags = '', text, signal }) {
    if (typeof pattern !== 'string' || typeof text !== 'string' || pattern.length > 10000 || text.length > 100000) {
        return Promise.reject(new Error('Mẫu regex giới hạn 10000 ký tự, văn bản kiểm thử giới hạn 100000 ký tự'));
    }
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('Agent đã dừng'), { name: 'AbortError' }));
    if (typeof Worker !== 'function') return Promise.reject(new Error('Môi trường hiện tại không hỗ trợ Worker cách ly, chưa thực hiện kiểm thử regex'));
    const code = `self.onmessage=function(event){try{var d=event.data,re=new RegExp(d.pattern,d.flags),matches=[],m;if(!re.global&&!re.sticky){m=re.exec(d.text);if(m)matches.push({index:m.index,match:m[0],groups:Array.from(m).slice(1),namedGroups:m.groups||null})}else{while((m=re.exec(d.text))&&matches.length<100){matches.push({index:m.index,match:m[0],groups:Array.from(m).slice(1),namedGroups:m.groups||null});if(m[0]==='')re.lastIndex++}}self.postMessage({ok:true,matches:matches,limited:matches.length>=100})}catch(e){self.postMessage({ok:false,error:e.message})}}`;
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        let worker;
        try { worker = new Worker(url); } catch (error) { URL.revokeObjectURL(url); reject(error); return; }
        const finish = (error, result) => {
            clearTimeout(timer); signal?.removeEventListener('abort', cancel); worker.terminate(); URL.revokeObjectURL(url);
            if (error) reject(error); else resolve(result);
        };
        const cancel = () => finish(Object.assign(new Error('Agent đã dừng'), { name: 'AbortError' }));
        const timer = setTimeout(() => finish(new Error('Kiểm thử regex quá 1000ms đã bị dừng, vui lòng đơn giản hóa biểu thức')), 1000);
        worker.onmessage = ({ data }) => data?.ok ? finish(null, data) : finish(new Error(data?.error || 'Kiểm thử regex thất bại'));
        worker.onerror = () => finish(new Error('Worker kiểm thử regex thất bại'));
        signal?.addEventListener('abort', cancel, { once: true });
        worker.postMessage({ pattern, flags, text });
    });
}
