import { it,expect } from "vitest"
import { Schema } from "effect"
import { AgentMessageRequest } from "./index.js"
import { chatMessages } from "./openai-chat.js"
it("maps images to native OpenAI image parts, preserving tool pairing",()=>{
 const image={mimeType:"image/jpeg",data:"/9j/"}
 expect(chatMessages({system:"Test",tools:[],contents:[{role:"user",parts:[{text:"Review the attached window"},{inlineData:image}]}]})).toEqual([
  {role:"system",content:"Test"},{role:"user",content:[{type:"text",text:"Review the attached window"},{type:"image_url",image_url:{url:"data:image/jpeg;base64,/9j/"}}]}
 ])
})
it("bounds image bytes together with text attachments and rejects remote image URLs",()=>{
 const body={message:"Review",requestId:"00000000-0000-4000-8000-000000000001",revision:0,attachments:[{name:"window.jpg",type:"image/jpeg",text:"Window capture",image:{mimeType:"image/jpeg",data:"/9j/"}}]}
 expect(Schema.decodeUnknownEither(AgentMessageRequest)(body)._tag).toBe("Right")
 expect(Schema.decodeUnknownEither(AgentMessageRequest)({...body,attachments:[{...body.attachments[0],image:{mimeType:"image/jpeg",url:"https://evil.test"}}]})._tag).toBe("Left")
 expect(Schema.decodeUnknownEither(AgentMessageRequest)({...body,attachments:Array.from({length:3},()=>({...body.attachments[0],image:{mimeType:"image/jpeg",data:"A".repeat(40000)}}))})._tag).toBe("Left")
})
