import { expect,it } from "vitest";
import { getCopy } from "../../i18n";
import { parseOpenRouterAdditionalSamplingInputs as parse } from "./profileAiConfiguration";

it("drops hidden OpenRouter values before OpenAI validation",()=>{
  const copy=getCopy("en");
  expect(parse(copy,true,"0.5","100","42","openai")).toEqual({enabled:true,topP:0.5});
  expect(parse(copy,true,"0.5","invalid","invalid","openai")).toEqual({enabled:true,topP:0.5});
  expect(parse(copy,true,"0.5","100","42","openrouter")).toEqual({enabled:true,topP:0.5,topK:100,seed:42});
});
