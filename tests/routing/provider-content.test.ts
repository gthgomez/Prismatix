import { expect, it } from 'vitest';
import { transformMessagesForAnthropic, transformMessagesForGoogle, transformMessagesForOpenAI } from '../../supabase/functions/router/router_logic.ts';

it('keeps image payloads provider-specific and scoped to the final user turn', () => {
  const messages = [{role:'assistant' as const, content:'before'}, {role:'user' as const, content:'describe'}];
  const images = [{mediaType:'image/png',data:'aW1n'}];
  expect(transformMessagesForOpenAI(messages,images)).toEqual([messages[0],{role:'user',content:[
    {type:'image_url',image_url:{url:'data:image/png;base64,aW1n'}},{type:'text',text:'describe'},
  ]}]);
  expect(transformMessagesForAnthropic(messages,images)).toEqual([messages[0],{role:'user',content:[
    {type:'image',source:{type:'base64',media_type:'image/png',data:'aW1n'}},{type:'text',text:'describe'},
  ]}]);
  expect(transformMessagesForGoogle(messages,images)).toEqual([{role:'model',parts:[{text:'before'}]},
    {role:'user',parts:[{inlineData:{mimeType:'image/png',data:'aW1n'}},{text:'describe'}]}]);
});
