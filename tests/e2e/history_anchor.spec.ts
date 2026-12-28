import { expect, test } from '@playwright/test';
import { isolatedChat } from './fixtures/isolatedChat';
import { signInAsMockUser } from './fixtures/mockAuth';

test('history keeps the reading position when a full and a final partial page arrive', async ({page,baseURL}) => {
  const {requests,checkIsolation} = await isolatedChat(page,baseURL);
  const chat = {
    id:'10000000-1000-4100-8100-000000000139',
    title:'Field journal',
    last_activity_at:'2026-06-01T00:00:00Z',
  };
  const entries = Array.from({length:296}, (_,i) => ({
    id: '10000000-1000-4100-8200-' + String(i+1).padStart(12,'0'),
    conversation_id: chat.id,
    created_at: new Date(Date.UTC(2026,4,20,1,i)).toISOString(),
    role: i%2 ? 'assistant' : 'user',
    content: 'Entry ' + String(i+1).padStart(4,'0') + (i%2
      ? ' **Observations**\n\n' + 'Recheck the measurement before making a decision. '.repeat(5)
      : ' What changed?'),
  }));
  const pages:number[]=[];
  await page.route('**/rest/v1/conversations*', route=>route.fulfill({json:[chat]}));
  await page.route('**/rest/v1/messages*', async route=>{
    const query=new URL(route.request().url()).searchParams;
    const before=query.get('or')?.match(/created_at\.lt\.([^,]+)/)?.[1];
    expect(route.request().method()).toBe('GET');
    expect(query.get('conversation_id')).toBe('eq.'+chat.id);
    expect(query.get('limit')).toBe(before?'50':'200');
    const rows=entries.filter(r=>!before||r.created_at<before).reverse().slice(0,before?50:200);
    pages.push(rows.length);
    await route.fulfill({json:rows});
  });
  await signInAsMockUser(page);
  await page.getByRole('button',{name:'Toggle conversations sidebar'}).click();
  await page.locator('.conversation-item-button').filter({hasText:chat.title}).click();
  const scroller=page.locator('.chat-messages');
  const rows=scroller.locator('.message');
  const earlier=page.getByRole('button',{name:'Load earlier messages'});
  const settle=()=>page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a=>a.effect?.getComputedTiming().iterations===1)
      .map(a=>a.finished.catch(()=>undefined)));
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  });
  await expect(rows).toHaveCount(200);
  await settle();
  for(const [name,total] of [['Entry 0097',250],['Entry 0047',296]] as const){
    await scroller.evaluate(el=>el.scrollTo({top:0,behavior:'instant'}));
    await settle();
    const anchor=rows.filter({hasText:name});
    const top=()=>anchor.evaluate(el=>el.getBoundingClientRect().top);
    const before=await top();
    await expect(anchor).toBeInViewport();
    await earlier.click();
    await expect(rows).toHaveCount(total);
    await settle();
    expect(Math.abs(await top()-before),name).toBeLessThanOrEqual(4);
  }
  await expect(earlier).toHaveCount(0);

  // Paint containment must preserve keyboard access to an
  // expanded action group, including in the middle of a paged transcript.
  const response = rows.nth(149);
  if (await page.evaluate(() => matchMedia('(min-width: 769px) and (hover: hover) and (pointer: fine)').matches &&
    CSS.supports('overflow-clip-margin', '8px'))) {
    await expect(response).toHaveCSS('contain', 'paint');
    await expect(response).toHaveCSS('overflow-clip-margin', '8px');
  } else {
    await expect(response).toHaveCSS('contain', 'none');
  }
  const more = response.locator('.message-more > summary');
  await more.focus();
  await more.press('Enter');
  const branch = response.getByRole('button', { name: 'Branch conversation from here' });
  await expect(branch).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(branch).toBeFocused();
  await expect(branch).toBeInViewport();
  expect(await branch.evaluate(button => {
    const box = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await branch.press('Escape');
  await expect(more).toBeFocused();
  await expect(branch).toBeHidden();
  expect(pages).toEqual([200,50,46]);
  expect(requests).toEqual([]);
  checkIsolation();
});
