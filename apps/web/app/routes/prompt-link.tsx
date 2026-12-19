import { useSearchParams } from "react-router"
import { linkedPrompt } from "@/lib/prompt-links"
import { Button } from "@/components/ui/button"
export function PromptLinkPage(){
 const [params]=useSearchParams()
 const prompt=linkedPrompt(params.get("prompt")??"")
 return <main className="mx-auto flex min-h-svh max-w-xl flex-col justify-center gap-4 px-6 py-10"><h1 className="text-xl font-semibold">Review this prompt</h1>
  <p className="text-sm text-muted-foreground">This text came from a link. Read it before sending. It cannot select a business, grant permissions, or start the agent automatically.</p>
  {prompt ? <><pre className="whitespace-pre-wrap break-words rounded-lg border p-4 font-sans text-sm">{prompt}</pre><div className="flex flex-wrap gap-3"><Button asChild><a href={`openrecord://new?prompt=${encodeURIComponent(prompt)}`}>Open Mac app</a></Button><Button variant="outline" asChild><a href={`/agent?ask=${encodeURIComponent(prompt)}`}>Use in web app</a></Button></div></> : <p role="alert">This prompt is empty or too long. Prompts can be at most 4,000 bytes.</p>}
 </main>
}
