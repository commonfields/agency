/** A link supplies only visible draft text; it never runs it or changes scope. */
export function linkedPrompt(raw:string):string|null {
 const text=raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,"").trim()
 return text && new TextEncoder().encode(text).length<=4000 ? text : null
}
export function safeReturnPath(raw:string|null):string {
 if(!raw || raw.length>20000 || !raw.startsWith("/") || raw.startsWith("//") || /[\\\u0000-\u0020]/.test(raw))return "/"
 try {const u=new URL(raw,"https://openrecord.invalid");return u.origin==="https://openrecord.invalid" ? u.pathname+u.search+u.hash : "/"}catch{return "/"}
}
