import { useEffect,useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
/** A capability arrives only in the fragment, never in referrers or HTTP logs. */
export function PairDevicePage(){
 const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get("token")??"")
 const [label,setLabel]=useState("My phone")
 const [pending,setPending]=useState(false)
 const [error,setError]=useState<string|null>(null)
 const [done,setDone]=useState(false)
 const [accountName,setAccountName]=useState<string|null>(null)
 useEffect(()=>{
  if(!/^ord_[A-Za-z0-9_-]{43}$/.test(token))return
  const abort=new AbortController()
  void fetch("/api/devices/inspect",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token}),referrerPolicy:"no-referrer",signal:abort.signal})
   .then(async r=>{if(!r.ok)throw Error("This pairing link is no longer available. Create a new one on your signed-in device.");const value:unknown=await r.json();if(typeof value!=="object" || value===null || !("accountName" in value) || typeof value.accountName!=="string")throw Error("The server returned an invalid invitation.");if(!abort.signal.aborted)setAccountName(value.accountName)})
   .catch((e:unknown)=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:"Could not verify this invitation.")})
  return()=>abort.abort()
 },[token])
 useEffect(()=>{history.replaceState(null,"","/pair");const meta=document.createElement("meta");meta.name="referrer";meta.content="no-referrer";document.head.append(meta);return()=>meta.remove()},[])
 return <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 px-6 py-10">
  <h1 className="text-xl font-semibold">Connect this device to OpenRecord</h1>
  <p className="break-all text-sm">Server: <strong>{location.origin}</strong></p>{accountName && <p className="text-sm">Account: <strong>{accountName}</strong></p>}
  {done ? <><p>This device is signed in. You can revoke its access from Settings → Account → Remote devices.</p><Button asChild><a href="/">Open OpenRecord</a></Button><p className="text-sm text-muted-foreground">On iPhone, use Share → Add to Home Screen. On Android, use your browser’s Install app or Add to Home screen option.</p></> : <>
   <p className="text-sm text-muted-foreground">Only continue if you created this link on your own signed-in device. It gives this device the same account access, expires after five minutes, and works once. The OpenRecord server must remain reachable.</p>
   {accountName && /^ord_[A-Za-z0-9_-]{43}$/.test(token) && <Button asChild variant="outline"><a referrerPolicy="no-referrer" href={`openrecord-mobile://pair?server=${encodeURIComponent(location.origin)}#token=${encodeURIComponent(token)}`}>Open native iPhone or Android app</a></Button>}
   <Label htmlFor="device-name">Device name</Label><Input id="device-name" value={label} maxLength={80} onChange={e=>setLabel(e.target.value)} />
   {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
   <Button disabled={pending || !accountName || !/^ord_[A-Za-z0-9_-]{43}$/.test(token) || !label.trim()} onClick={()=>{
    setPending(true);setError(null)
    void fetch("/api/devices/redeem",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({token,label:label.trim()}),referrerPolicy:"no-referrer"})
      .then(r=>{if(!r.ok)throw Error(r.status===409 ? "You are signed in to a different account, or have reached the device limit. Sign out or revoke an unused device, then try again." : r.status===404 ? "This link expired, was revoked, or has already been used. Create a new one on your signed-in device." : "This device could not connect. Check the server and try again.");setDone(true)})
      .catch((e:unknown)=>setError(e instanceof Error?e.message:"Connection failed"))
      .finally(()=>setPending(false))
   }}>{pending?"Connecting…":"Connect this device"}</Button>
   {!token && <p className="text-sm">Create a pairing link in OpenRecord’s Account settings on a device where you are already signed in.</p>}
  </>}
 </main>
}
