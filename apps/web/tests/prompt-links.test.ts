import { it,expect } from "vitest"
import { linkedPrompt,safeReturnPath } from "../app/lib/prompt-links"
it("strips invisible instructions and refuses oversized prompts",()=>{
 expect(linkedPrompt("Read\u202e this\u0000")).toBe("Read this")
 expect(linkedPrompt("x".repeat(4001))).toBeNull()
 expect(linkedPrompt("👋".repeat(1001))).toBeNull()
 expect(linkedPrompt("Hello 👋")).toBe("Hello 👋")
})
it("keeps sign-in return paths on this server",()=>{
 for(const target of ["https://evil.test","//evil.test","/\\evil.test","/\n/evil.test"])expect(safeReturnPath(target)).toBe("/")
 expect(safeReturnPath("/agent?ask=Review%20this")).toBe("/agent?ask=Review%20this")
})
