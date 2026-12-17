import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile, mkdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { accounts, xReadAuthorization } from "../scripts/social-connections.mjs";
import { campaignUrl, DISCLOSURE, ORIGIN, hash, validateManifest, imageDimensions, safeRead } from "../scripts/social/policy.mjs";
import { makeApi, xAuthorization, safeError, SocialError, publishPlatform } from "../scripts/social/adapters.mjs";
import { executeRelease, reconcileRelease, loadLedger, recoverRecordedResults } from "../scripts/social/ledger.mjs";
import { trustedContext, verifiedDeployment, verifyLiveRelease, run } from "../scripts/social/run.mjs";
import { collectMetrics } from "../scripts/social/metrics.mjs";
import { metricEvents, reportMetricsToPostHog, reportingStatus } from "../scripts/social/reporting.mjs";

const digest="a".repeat(64), commit="b".repeat(40);
const env={X_API_KEY:"test-key",X_API_SECRET:"secret-canary",X_ACCESS_TOKEN:"test-token",X_ACCESS_TOKEN_SECRET:"test-secret"};
function fixture(){
  const release={schema:"sorry-tomorrow-social-release-v1",internalId:"ST-TEST",slug:"test",title:"Test",number:11,canonicalUrl:"https://sorrytomorrow.com/comics/test/",approval3Sha256:digest,sourceManifestSha256:digest,releaseAuthoritySha256:digest,panelOrder:["p1"],platforms:{}};
  for(const p of ["x","instagram","facebook"])release.platforms[p]={accountId:p==="x"?accounts.xUserId:p==="instagram"?accounts.instagramId:accounts.facebookPageId,posts:[{text:`Test\n${campaignUrl("test",11,p)}`,media:[{path:`public/social/test/${p}/p1.${p==="instagram"?"jpg":"png"}`,sha256:digest,bytes:100,width:1000,height:1000,type:p==="instagram"?"image/jpeg":"image/png",alt:"Complete panel.",panelIds:["p1"]}]}]};
  const approved={manifestSha256:digest,approval3Sha256:digest,sourceManifestSha256:digest,releaseAuthoritySha256:digest,internalId:"ST-TEST"};
  return {release,approved,catalog:{episodes:[{internalId:"ST-TEST",slug:"test",title:"Test",publicNumber:11,art:[{}]}]},policy:{baselineExcludedIds:[],xMonthlyCapUsd:5,xReservePerPostUsd:0.5}};
}
function exactCaptionFixture(link=ORIGIN, fields={}){
  const f=fixture(),text=`Test\n\n${link}\n\nAI-assisted comic by Sorry, Tomorrow.`;
  const caption={title:f.release.title,text,textSha256:hash(text),sourceCaption:{sha256:hash(`${text}\n`)},approval3:{sha256:f.release.approval3Sha256},sourceManifest:{sha256:f.release.sourceManifestSha256},releaseAuthority:{sha256:f.release.releaseAuthoritySha256},...fields};
  f.policy.exactApprovedCaptions={[f.release.internalId]:caption};
  for(const destination of Object.values(f.release.platforms))destination.posts[0].text=caption.text;
  f.policy.historicalCaptionManifests={[f.approved.manifestSha256]:{
    internalId:f.release.internalId,approval3Sha256:f.release.approval3Sha256,
    sourceManifestSha256:f.release.sourceManifestSha256,releaseAuthoritySha256:f.release.releaseAuthoritySha256,
    postTextSha256:Object.fromEntries(Object.entries(f.release.platforms).map(([platform,d])=>[platform,d.posts.map(post=>hash(post.text))]))
  }};
  return {...f,caption};
}
test("approved manifest binds complete story, exact account and campaign URLs",()=>{const f=fixture();assert.equal(validateManifest(f.release,f.approved,f.catalog,f.policy),f.release);});
test("exact owner-approved canonical caption is accepted unchanged on every destination",()=>{
  const canonicalUrl=fixture().release.canonicalUrl,f=exactCaptionFixture(canonicalUrl,{canonicalUrl});
  assert.equal(validateManifest(f.release,f.approved,f.catalog,f.policy),f.release);
  for(const destination of Object.values(f.release.platforms))assert.equal(destination.posts[0].text,f.caption.text);
});
test("exact homepage caption remains valid without a canonical URL declaration",()=>{
  const f=exactCaptionFixture();assert.equal(validateManifest(f.release,f.approved,f.catalog,f.policy),f.release);
  const unbound=exactCaptionFixture(f.release.canonicalUrl);
  assert.throws(()=>validateManifest(unbound.release,unbound.approved,unbound.catalog,unbound.policy),/Unexpected campaign link/);
});
for(const [name,url] of [
  ["unrelated same-origin URL",`${ORIGIN}/about/`],
  ["offsite URL","https://elsewhere.example/comics/test/"],
  ["mismatched comic slug",`${ORIGIN}/comics/another-comic/`],
  ["homepage",ORIGIN],
  ["tracking query",`${ORIGIN}/comics/test/?utm_source=x`],
  ["null",null],
  ["undefined",undefined],
  ["empty string",""],
])test(`exact canonical caption rejects ${name} in the URL declaration`,()=>{
  const f=exactCaptionFixture(fixture().release.canonicalUrl,{canonicalUrl:url});
  assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy),/Exact caption canonical URL differs/);
});
for(const [name,link] of [
  ["unrelated same-origin URL",`${ORIGIN}/about/`],
  ["offsite URL","https://elsewhere.example/comics/test/"],
  ["mismatched comic slug",`${ORIGIN}/comics/another-comic/`],
  ["additional URL",`${ORIGIN}/comics/test/\n${ORIGIN}`],
])test(`exact canonical caption rejects ${name} even when caption hashes match`,()=>{
  const f=exactCaptionFixture(link,{canonicalUrl:fixture().release.canonicalUrl});
  assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy),/Unexpected campaign link/);
});
for(const url of ["https://elsewhere.example/comics/test/",`${ORIGIN}/comics/another-comic/`])test(`release canonical binding cannot be redirected to ${url}`,()=>{
  const f=exactCaptionFixture(url,{canonicalUrl:url});f.release.canonicalUrl=url;
  assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy));
});
for(const [field,message] of [
  ["textSha256",/Exact caption record changed/],
  ["sourceCaption",/Exact caption source bytes differ/],
  ["approval3",/Exact caption Approval 3 differs/],
  ["sourceManifest",/Exact caption source manifest differs/],
  ["releaseAuthority",/Exact caption release authority differs/],
])test(`exact canonical caption rejects changed ${field}`,()=>{
  const canonicalUrl=fixture().release.canonicalUrl,f=exactCaptionFixture(canonicalUrl,{canonicalUrl});
  if(field==="textSha256")f.caption[field]="c".repeat(64);else f.caption[field].sha256="c".repeat(64);
  assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy),message);
});
for(const platform of ["x","instagram","facebook"])test(`exact canonical caption rejects changed ${platform} post text`,()=>{
  const canonicalUrl=fixture().release.canonicalUrl,f=exactCaptionFixture(canonicalUrl,{canonicalUrl});
  f.release.platforms[platform].posts[0].text+=" Changed.";
  assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy),/Caption differs from exact owner approval/);
});
test("new captions omit credit and retain exact per-platform campaign URLs",()=>{
  for(const platform of ["x","instagram","facebook"]){
    const compliant=fixture();assert.equal(validateManifest(compliant.release,compliant.approved,compliant.catalog,compliant.policy),compliant.release);
    const banned=fixture();banned.release.platforms[platform].posts[0].text+=`\n${DISCLOSURE}`;
    assert.throws(()=>validateManifest(banned.release,banned.approved,banned.catalog,banned.policy),/AI-generation credit/);
    const missingTracking=fixture();missingTracking.release.platforms[platform].posts[0].text=`Test\n${missingTracking.release.canonicalUrl}`;
    assert.throws(()=>validateManifest(missingTracking.release,missingTracking.approved,missingTracking.catalog,missingTracking.policy),/Unexpected campaign link/);
    const wrongPlatform=fixture();wrongPlatform.release.platforms[platform].posts[0].text=`Test\n${campaignUrl("test",11,platform==="x"?"facebook":"x")}`;
    assert.throws(()=>validateManifest(wrongPlatform.release,wrongPlatform.approved,wrongPlatform.catalog,wrongPlatform.policy),/Unexpected campaign link/);
  }
});
test("Laundry from Work pins its exact approved caption and native destination media without a titled-edition substitution",async()=>{
  const slug="working-from-home-or-laundry-from-work",internalId="ST-LAUNDRY-FROM-WORK";
  const title="Working from Home, or Laundry from Work?",canonicalUrl=`${ORIGIN}/comics/${slug}/`;
  const expectedCaption=`${title}\n\n${canonicalUrl}\n\nAI-assisted comic by Sorry, Tomorrow.`;
  const expectedAlt="Miles sits in an office chair, folding a clean blue T-shirt in a laundry room overflowing with clothes. A washer and dryer are stacked behind him. On a laptop beside him, his own video-call preview shows the same hoodie and headset in an immaculate office.";
  const manifestBytes=await readFile(new URL(`../social/releases/${slug}.json`,import.meta.url));
  const release=JSON.parse(manifestBytes);
  const [policy,catalog,approvedIndex]=await Promise.all(["social/policy.json","content/episodes.json","social/approved-releases.json"].map(async file=>JSON.parse(await readFile(new URL(`../${file}`,import.meta.url),"utf8"))));
  const approved=approvedIndex[slug],caption=policy.exactApprovedCaptions[internalId];
  assert.equal(hash(manifestBytes),approved.manifestSha256);
  assert.equal(validateManifest(release,approved,catalog,policy),release);
  assert.equal(release.internalId,internalId);
  assert.equal(release.title,title);
  assert.equal(release.number,14);
  assert.equal(release.canonicalUrl,canonicalUrl);
  assert.equal(release.sourceManifestSha256,"85f52643b29677d2e5c37cfcf03c10ff42751d3157bf26ee222ce6b3e25daa24");
  assert.deepEqual(release.panelOrder,["p1"]);
  assert.equal(caption.text,expectedCaption);
  assert.equal(caption.textSha256,hash(expectedCaption));
  assert.equal(caption.sourceCaption.sha256,hash(`${expectedCaption}\n`));
  assert.equal(caption.canonicalUrl,canonicalUrl);
  for(const platform of ["x","instagram","facebook"]){
    const destination=release.platforms[platform],isX=platform==="x";
    assert.equal(destination.posts.length,1,platform);
    const post=destination.posts[0];
    assert.equal(post.text,expectedCaption,platform);
    assert.equal(post.media.length,1,platform);
    const media=post.media[0],bytes=await readFile(new URL(`../${media.path}`,import.meta.url));
    assert.equal(media.path,`public/social/${slug}/${platform}/p1.${isX?"png":"jpg"}`);
    assert.equal(media.sha256,isX?"17578efefa4afb0b8a172a35c55b5eb9edbecad74881774a3fc75f53288331d3":"8ae37da5f888979b260b74845141c5bd93228dc5458dc98fb94c95684baa700a");
    assert.equal(hash(bytes),media.sha256,platform);
    assert.equal(bytes.length,isX?3824696:864970,platform);
    assert.equal(media.bytes,bytes.length,platform);
    assert.deepEqual(imageDimensions(bytes),{type:isX?"image/png":"image/jpeg",width:1351,height:1244});
    assert.deepEqual([media.width,media.height],[1351,1244]);
    assert.equal(media.alt,expectedAlt);
    assert.deepEqual(media.panelIds,["p1"]);
    const changed=structuredClone(release);
    changed.platforms[platform].posts[0].text+= " Changed.";
    assert.throws(()=>validateManifest(changed,approved,catalog,policy),/Caption differs from exact owner approval/);
  }
  const withoutExactApproval=structuredClone(policy);
  delete withoutExactApproval.exactApprovedCaptions[internalId];
  assert.throws(()=>validateManifest(release,approved,catalog,withoutExactApproval),/Unexpected campaign link/);
});
for(const [name,change]of [
  ["wrong account",r=>r.platforms.x.accountId="999"],
  ["missing panel",r=>r.platforms.facebook.posts[0].media[0].panelIds=[]],
  ["duplicate panel",r=>r.platforms.x.posts[0].media.push(r.platforms.x.posts[0].media[0])],
  ["PNG on Instagram",r=>r.platforms.instagram.posts[0].media[0].type="image/png"],
  ["path traversal",r=>r.platforms.x.posts[0].media[0].path="public/social/test/../private.png"],
  ["external caption link",r=>r.platforms.x.posts[0].text+= " https://elsewhere.example/"],
  ["missing campaign link",r=>r.platforms.x.posts[0].text="Test"],
  ["unapproved mention",r=>r.platforms.x.posts[0].text+=" @someone"],
  ["oversized media",r=>r.platforms.x.posts[0].media[0].bytes=5_000_001],
])test(`rejects ${name}`,()=>{const f=fixture();change(f.release);assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy));});
test("baseline blocks old comics regardless of a new manifest",()=>{const f=fixture();f.policy.baselineExcludedIds.push("ST-TEST");assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy));});
test("approval mismatch is not an approved boolean",()=>{const f=fixture();f.approved.approval3Sha256="c".repeat(64);assert.throws(()=>validateManifest(f.release,f.approved,f.catalog,f.policy));});
test("OAuth JSON POST signs a method-specific base; GET matches existing independent implementation",()=>{
  const opt={nonce:"fixed",timestamp:"1"},url="https://api.x.com/2/users/me";
  assert.equal(xAuthorization("GET",url,env,opt),xReadAuthorization(url,{apiKey:env.X_API_KEY,apiSecret:env.X_API_SECRET,accessToken:env.X_ACCESS_TOKEN,accessTokenSecret:env.X_ACCESS_TOKEN_SECRET},opt));
  assert.notEqual(xAuthorization("POST",url,env,opt),xAuthorization("GET",url,env,opt));
  assert.throws(()=>xAuthorization("POST","https://evil.example/2/tweets",env));
});
test("provider errors and network exceptions never echo credentials or retry",async()=>{
  let count=0;
  const api=makeApi({env,fetchImpl:async()=>{count++;return new Response(JSON.stringify({error:{code:190,message:"secret-canary"}}),{status:400});}});
  await assert.rejects(api.request("x","POST","/2/tweets",{text:"Test"}),e=>{assert.deepEqual(safeError(e),{code:"provider_rejected_request",httpStatus:400,providerCode:190});return true;});assert.equal(count,1);
  const bad=makeApi({env,fetchImpl:async()=>{throw Error("secret-canary");}});
  await assert.rejects(bad.request("x","GET","/2/users/me"),e=>!JSON.stringify(safeError(e)).includes("secret-canary"));
});
test("fork, PR, non-main and failed deployment contexts cannot access the publisher",()=>{
  const e={GITHUB_ACTIONS:"true",GITHUB_REPOSITORY:accounts.repository,GITHUB_REF:"refs/heads/main",GITHUB_EVENT_NAME:"workflow_run"};
  const payload={action:"completed",repository:{full_name:accounts.repository},workflow_run:{head_repository:{full_name:accounts.repository},head_branch:"main",event:"push",conclusion:"success",path:".github/workflows/pages.yml"}};
  assert.equal(trustedContext(e,payload),true);
  for(const bad of [{...e,GITHUB_REF:"refs/heads/other"},{...e,GITHUB_EVENT_NAME:"pull_request"},{...e,GITHUB_REPOSITORY:"attacker/fork"}])assert.equal(trustedContext(bad,payload),false);
  assert.equal(trustedContext(e,{...payload,workflow_run:{...payload.workflow_run,head_repository:{full_name:"attacker/fork"}}}),false);
  assert.equal(trustedContext(e,{...payload,workflow_run:{...payload.workflow_run,event:"pull_request"}}),false);
});
test("build success alone is not a verified Pages deployment",async()=>{
  const gh=async(_m,p)=>p.includes("git/ref")?{object:{sha:commit}}:p.endsWith("/jobs?per_page=100")?{jobs:[{name:"build",conclusion:"success"}]}:{workflow_runs:[{id:1,head_sha:commit,head_repository:{full_name:accounts.repository},head_branch:"main",conclusion:"success",event:"push"}]};
  await assert.rejects(verifiedDeployment(gh,commit,{}));
});
test("a stale upstream workflow does not publish a newer main checkout",async()=>{
  const gh=async(_m,p)=>p.includes("git/ref")?{object:{sha:commit}}:{head_sha:"c".repeat(40)};
  assert.equal(await verifiedDeployment(gh,commit,{workflow_run:{id:1}}),null);
});
test("a redirected or changed public asset fails before upload",async()=>{
  const f=fixture();let n=0;
  await assert.rejects(verifyLiveRelease(f.release,async(_url,opts)=>{assert.equal(opts.redirect,"error");return new Response(n++===0?'<article data-comic-slug="test">':'wrong bytes');}));
});
test("safeRead rejects symlinks escaping the checkout",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"st-social-read-"));const outside=await mkdtemp(path.join(tmpdir(),"st-social-outside-"));
  await writeFile(path.join(outside,"canary"),"private");await symlink(outside,path.join(root,"link"),process.platform==="win32"?"junction":"dir");await assert.rejects(safeRead(root,"link/canary"));
});
test("PNG dimensions are decoded from bytes and unknown formats fail",()=>{
  const b=Buffer.alloc(34);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.write("IHDR",12);b.writeUInt32BE(1480,16);b.writeUInt32BE(1420,20);
  assert.deepEqual(imageDimensions(b),{type:"image/png",width:1480,height:1420});assert.throws(()=>imageDimensions(Buffer.from("pretend jpg")));
});
test("ledger absence never silently starts posting or resets a baseline",async()=>{await assert.rejects(loadLedger(async()=>null));});
test("existing attempts are never replayed, including partial and uncertain ones",async()=>{
  const f=fixture();let writes=0;
  const record={manifestSha256:digest,platforms:{x:{status:"published",verified:[{id:"1"}]},instagram:{status:"reserved",steps:{upload:{status:"in-flight"}}},facebook:{status:"reconciliation-required"}}};
  const ledger={data:{baselineExcludedIds:[],releases:{"ST-TEST":record}},save:async()=>{writes++;}};
  const result=await executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api:{request:()=>{throw Error("Unexpected API call");}},root:".",policy:f.policy});
  assert.deepEqual(result.map(r=>r.status),["already-published","reconciliation-required","reconciliation-required"]);assert.equal(writes,0);
});
test("a budget-blocked X release can resume only with zero prior mutations and within the configured cap",async()=>{
  const f=fixture(),root=await mkdtemp(path.join(tmpdir(),"st-social-budget-retry-"));
  await mkdir(path.join(root,"public/social/test/x"),{recursive:true});
  await writeFile(path.join(root,f.release.platforms.x.posts[0].media[0].path),"approved test bytes");
  const now=new Date("2026-10-08T23:00:00.000Z"),recent=Object.fromEntries(Array.from({length:9},(_,i)=>[`prior-${i}`,{platforms:{x:{startedAt:new Date(now.getTime()-i*60_000).toISOString(),xReservedUsd:i===0?0.5:0.5}}}]));
  const blocked={status:"blocked-budget",startedAt:now.toISOString(),steps:{},results:[]};
  const record={manifestSha256:digest,platforms:{x:blocked,instagram:{status:"published",verified:[]},facebook:{status:"published",verified:[]}}};
  const ledger={data:{baselineExcludedIds:[],releases:{...recent,"ST-TEST":record}},save:async()=>{}};
  const calls=[];const api={request:async(_platform,method,url,body)=>{calls.push({method,url,body});
    if(method==="GET")return{data:{id:"102",author_id:accounts.xUserId,text:f.release.platforms.x.posts[0].text,attachments:{media_keys:["3_101"]}},includes:{media:[{media_key:"3_101",type:"photo",width:1000,height:1000,alt_text:"Complete panel."}]}};
    if(url==="/2/media/upload")return{data:{id:"101",media_key:"3_101"}};
    if(url==="/2/media/metadata")return{data:{id:"101"}};
    return{data:{id:"102"}};
  }};
  const result=await executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api,root,policy:f.policy,now:()=>now});
  assert.deepEqual(result.map(item=>item.status),["published","already-published","already-published"]);
  assert.equal(record.platforms.x.status,"published");assert.equal(record.platforms.x.xReservedUsd,0.5);assert.equal(calls.length,4);
  assert.equal(recent["prior-0"].platforms.x.xReservedUsd,0.5);
});
test("the X reserve still blocks attempts that would exceed its configured monthly cap",async()=>{
  const f=fixture(),now=new Date("2026-10-08T23:00:00.000Z"),blocked={status:"blocked-budget",startedAt:now.toISOString(),steps:{},results:[]};let calls=0;
  const ledger={data:{baselineExcludedIds:[],releases:{prior:{platforms:{x:{startedAt:now.toISOString(),xReservedUsd:5}}},"ST-TEST":{manifestSha256:digest,platforms:{x:blocked,instagram:{status:"published",verified:[]},facebook:{status:"published",verified:[]}}}}},save:async()=>{}};
  const result=await executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api:{request:async()=>{calls++;throw Error("Must stay blocked");}},root:".",policy:f.policy,now:()=>now});
  assert.deepEqual(result.map(item=>item.status),["blocked-budget","already-published","already-published"]);assert.equal(blocked.status,"blocked-budget");assert.equal(calls,0);
});
test("a blocked X record with mutation evidence is never eligible for automatic retry",async()=>{
  const f=fixture(),blocked={status:"blocked-budget",steps:{"post-0-image-0":{status:"done"}},results:[]};let calls=0;
  const ledger={data:{baselineExcludedIds:[],releases:{"ST-TEST":{manifestSha256:digest,platforms:{x:blocked}}}},save:async()=>{}};
  await assert.rejects(executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api:{request:async()=>{calls++;}},root:".",policy:f.policy}),/no mutation attempts/);assert.equal(calls,0);
});
test("no media write occurs when durable intent cannot be recorded",async()=>{
  const f=fixture();let calls=0;
  const ledger={data:{baselineExcludedIds:[],releases:{}},save:async()=>{throw new SocialError("github_request_failed");}};
  await assert.rejects(executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api:{request:async()=>{calls++;}},root:".",policy:f.policy}));assert.equal(calls,0);
});
test("uncertain mutation keeps durable intent and never blind-retries on another run",async()=>{
  const f=fixture();const root=await mkdtemp(path.join(tmpdir(),"st-social-engine-"));
  await mkdir(path.join(root,"public/social/test/x"),{recursive:true});await writeFile(path.join(root,f.release.platforms.x.posts[0].media[0].path),"approved test bytes");
  let calls=0,saved;
  const ledger={data:{baselineExcludedIds:[],releases:{}},save:async()=>{saved=structuredClone(ledger.data);}};
  const api={request:async()=>{calls++;throw new SocialError("network_or_redirect_outcome_unknown");}};
  await executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api,root,policy:f.policy});
  assert.equal(calls,3);assert.equal(saved.releases["ST-TEST"].platforms.x.steps["post-0-image-0"].status,"in-flight");
  await executeRelease({entry:{release:f.release,manifestSha256:digest},ledger,api,root,policy:f.policy});assert.equal(calls,3);
});
test("reconciliation without a durable published ID is read-only and stops",async()=>{
  const f=fixture();let calls=0;const ledger={data:{releases:{"ST-TEST":{manifestSha256:digest,platforms:{x:{status:"reconciliation-required",results:[]}}}}},save:async()=>{}};
  const result=await reconcileRelease({entry:{release:f.release,manifestSha256:digest},ledger,api:{request:async()=>{calls++;}}});
  assert.equal(result[0].status,"manual-reconciliation-required");assert.equal(calls,0);
});
test("Instagram AI label belongs to parent only, ordered children and alt text are explicit",async()=>{
  const f=fixture();const destination=f.release.platforms.instagram;destination.posts[0].media.push({...destination.posts[0].media[0],panelIds:["p2"],alt:"Second panel."});
  const calls=[];let id=100;
  const api={request:async(_p,method,url,body)=>{calls.push({method,url,body});return method==="GET"?{status_code:"FINISHED"}:{id:String(id++)};}};
  const results=await publishPlatform({platform:"instagram",destination,root:".",api,step:async(_n,fn)=>fn(),sleep:async()=>{}});
  assert.equal(results.length,1);assert.equal(calls[0].body.alt_text,"Complete panel.");assert.equal(calls[0].body.is_ai_generated,undefined);
  assert.deepEqual(calls[2].body.children,["100","101"]);assert.equal(calls[2].body.is_ai_generated,true);
  assert.equal(calls.at(-1).body.creation_id,"102");
});

test("reconcile recovers a saved publish ID even if the process stopped before results assignment",async()=>{
  const f=fixture(),expected=f.release.platforms.x.posts[0];let calls=0;
  const state={status:"reserved",results:[],steps:{"post-0-image-0":{status:"done",result:{id:"101",mediaKey:"3_101"}},"post-0-publish":{status:"done",result:{id:"102",url:"https://x.com/sorrytomorrowco/status/102"}}}};
  const ledger={data:{releases:{"ST-TEST":{manifestSha256:digest,platforms:{x:state}}}},save:async()=>{}};
  const api={request:async(_p,method)=>{assert.equal(method,"GET");calls++;return {data:{id:"102",author_id:accounts.xUserId,text:expected.text,attachments:{media_keys:["3_101"]}},includes:{media:[{media_key:"3_101",type:"photo",width:1000,height:1000,alt_text:"Complete panel."}]}};}};
  const result=await reconcileRelease({entry:{release:f.release,manifestSha256:digest},ledger,api});assert.equal(result[0].status,"published");assert.equal(calls,1);assert.equal(state.results[0].id,"102");
  assert.deepEqual(recoverRecordedResults({steps:{"post-0-image-0":{status:"done",result:{id:"101"}}}},f.release.platforms.x),[]);
});

test("health works without website assets or a successful newest deployment",async()=>{
  const root=await mkdtemp(path.join(tmpdir(),"st-health-"));await mkdir(path.join(root,"social"));
  await writeFile(path.join(root,"social/policy.json"),JSON.stringify({metaDataAccessExpiresAt:new Date(Date.now()+40*86400000).toISOString()}));
  const eventPath=path.join(root,"event.json");await writeFile(eventPath,JSON.stringify({repository:{full_name:accounts.repository}}));
  const calls=[];
  const fetchImpl=async url=>{calls.push(url);assert.ok(!url.includes("/actions/"));let body;
    if(url.includes("api.x.com"))body={data:{id:accounts.xUserId,username:accounts.xHandle}};
    else if(url.includes("/me?"))body={id:accounts.facebookPageId,instagram_business_account:{id:accounts.instagramId}};
    else if(url.includes("graph.facebook.com"))body={id:accounts.instagramId,username:accounts.instagramHandle};
    else body={sha:"ledger-sha",content:Buffer.from(JSON.stringify({schema:"sorry-tomorrow-social-ledger-v1",baselineExcludedIds:[],releases:{}})).toString("base64")};
    return new Response(JSON.stringify(body));};
  const report=await run({root,mode:"health",env:{...env,META_PAGE_ACCESS_TOKEN:"meta-test",GITHUB_TOKEN:"github-test",GITHUB_ACTIONS:"true",GITHUB_REPOSITORY:accounts.repository,GITHUB_REF:"refs/heads/main",GITHUB_EVENT_NAME:"schedule",GITHUB_EVENT_PATH:eventPath},fetchImpl});
  assert.equal(report.status,"passed");assert.equal(calls.length,4);
});

test("metrics keeps missing counts unavailable and never reads unverified posts",async()=>{
  const ledger={
    data:{releases:{"ST-TEST":{
      slug:"test",createdAt:new Date().toISOString(),
      platforms:{
        x:{status:"published",verified:[{id:"102",url:"https://x.com/sorrytomorrowco/status/102"}],metrics:[]},
        instagram:{status:"reconciliation-required",verified:[{id:"103"}]}
      }
    }}},
    save:async()=>{}
  };
  let calls=0;const api={request:async(_p,method)=>{assert.equal(method,"GET");calls++;return{data:{public_metrics:{like_count:0,reply_count:-1}}};}};
  const result=await collectMetrics({ledger,api});assert.equal(calls,1);assert.equal(result[0].posts[0].metrics.like_count,0);assert.equal(result[0].posts[0].metrics.impression_count,null);assert.equal(result[0].posts[0].metrics.reply_count,null);
  assert.equal(ledger.data.releases["ST-TEST"].platforms.x.metrics,undefined);
  assert.ok(!JSON.stringify(ledger.data).includes("impression_count"));
});

for(const selected of ["","the-assistants-assistant"])test(`metrics excludes withdrawn history while checking its replacement (${selected||"all releases"})`,async()=>{
  const slug="the-assistants-assistant",now=new Date("2026-09-30T12:00:00.000Z");
  const record=(ids,createdAt)=>({slug,createdAt,manifestSha256:digest,platforms:Object.fromEntries(["x","instagram","facebook"].map((platform,i)=>[platform,{
    status:"published",verified:[{id:ids[i],url:`https://example.com/${ids[i]}`,publishedAt:"2026-09-01T12:00:00.000Z"}],
    results:[{id:ids[i]}],steps:{publish:{status:"done",result:{id:ids[i]}}},
    metricsLastCheck:{observedAt:"2026-09-02T12:00:00.000Z",posts:[{id:ids[i],status:"observed"}]}
  }]))});
  const withdrawn=record(["101","103","123_105"],"2026-09-01T12:00:00.000Z");
  withdrawn.withdrawal={status:"withdrawn-do-not-republish",executionStatus:"post-deletions-provider-confirmed"};
  const original=structuredClone(withdrawn),replacement=record(["201","203","123_205"],"2026-09-03T12:00:00.000Z");
  const other={slug:"other",createdAt:"2026-09-04T12:00:00.000Z",platforms:{x:{status:"published",verified:[{id:"301"}]}}};
  const ledger={data:{releases:{original:withdrawn,"original@replacement":replacement,other}},save:async()=>assert.deepEqual(withdrawn,original)};
  const calls=[],api={request:async(platform,method,endpoint)=>{
    assert.equal(method,"GET");
    const id=platform==="x"?endpoint.match(/^\/2\/tweets\/([^?]+)/)[1]:endpoint.split("/")[2].split("?")[0];
    calls.push(id);
    if(platform==="x")return{data:{created_at:now.toISOString(),public_metrics:{impression_count:0,like_count:0,reply_count:0,retweet_count:0,quote_count:0,bookmark_count:0}}};
    if(platform==="instagram")return{timestamp:now.toISOString(),like_count:0,comments_count:0,saved_count:0,shares_count:0};
    return endpoint.includes("/insights?")?{data:[{name:"post_media_view",values:[{value:0}]},{name:"post_reactions_like_total",values:[{value:0}]}]}:{created_time:now.toISOString()};
  }};
  const snapshots=await collectMetrics({ledger,api,selected,now});
  const expected=selected?["201","203","123_205"]:["301","201","203","123_205"];
  assert.deepEqual([...new Set(calls)],expected);
  assert.deepEqual(snapshots.flatMap(snapshot=>snapshot.posts.map(post=>post.id)),expected);
  assert.deepEqual(metricEvents(snapshots).map(event=>event.properties.post_id),expected);
  assert.equal(reportingStatus(snapshots,{status:"accepted-persistence-not-yet-verified"}),"passed");
  assert.deepEqual(withdrawn,original);
  for(const state of Object.values(replacement.platforms))assert.equal(state.metricsLastCheck.observedAt,now.toISOString());
});

test("metrics applies the ten-release cap after excluding every withdrawal record",async()=>{
  const releases={};
  for(let i=1;i<=11;i++){
    releases[`active-${i}`]={slug:`active-${i}`,createdAt:`2026-09-${String(i).padStart(2,"0")}T12:00:00.000Z`,platforms:{x:{status:"published",verified:[{id:String(200+i)}]}}};
    releases[`withdrawn-${i}`]={slug:`withdrawn-${i}`,createdAt:`2026-09-${String(i+11).padStart(2,"0")}T12:00:00.000Z`,withdrawal:i===11?{}:{status:"withdrawn-do-not-republish"},platforms:{x:{status:"published",verified:[{id:String(100+i)}]}}};
  }
  const calls=[],ledger={data:{releases},save:async()=>{}},api={request:async(_platform,method,endpoint)=>{assert.equal(method,"GET");calls.push(endpoint.match(/^\/2\/tweets\/([^?]+)/)[1]);return{data:{public_metrics:{like_count:1}}};}};
  const snapshots=await collectMetrics({ledger,api});
  assert.deepEqual(calls,Array.from({length:10},(_,i)=>String(211-i)));
  assert.deepEqual(snapshots.map(snapshot=>snapshot.slug),Array.from({length:10},(_,i)=>`active-${11-i}`));
  assert.equal(releases["active-1"].platforms.x.metricsLastCheck,undefined);
  for(let i=1;i<=11;i++)assert.equal(releases[`withdrawn-${i}`].platforms.x.metricsLastCheck,undefined);
});

test("metrics scrubs private counts from skipped withdrawals without changing operational history",async()=>{
  const state={status:"published",verified:[{id:"101",publishedAt:"2026-09-01T12:00:00.000Z"}],metricsLastCheck:{observedAt:"2026-09-02T12:00:00.000Z",posts:[{id:"101",status:"observed"}]}};
  const withdrawn={slug:"withdrawn",withdrawal:{status:"withdrawn-do-not-republish"},platforms:{x:structuredClone(state)}};
  const expected=structuredClone(withdrawn);withdrawn.platforms.x.metrics=[{secret_count:123}];
  let saves=0;
  const ledger={data:{releases:{withdrawn}},save:async()=>{saves++;assert.deepEqual(withdrawn,expected);}};
  const snapshots=await collectMetrics({ledger,api:{request:async()=>assert.fail("Withdrawn posts must not be queried")}});
  assert.deepEqual(snapshots,[]);assert.deepEqual(withdrawn,expected);assert.equal(saves,1);
});

async function runWithdrawnMetricsFixture(mode,failure=""){
  const root=await mkdtemp(path.join(tmpdir(),"st-withdrawn-metrics-"));await mkdir(path.join(root,"social"));
  await writeFile(path.join(root,"social/policy.json"),JSON.stringify({metaDataAccessExpiresAt:new Date(Date.now()+40*86400000).toISOString()}));
  const eventPath=path.join(root,"event.json");await writeFile(eventPath,JSON.stringify({repository:{full_name:accounts.repository}}));
  const slug="the-assistants-assistant";
  const withdrawn={slug,createdAt:"2026-09-01T12:00:00.000Z",withdrawal:{status:"withdrawn-do-not-republish",executionStatus:"post-deletions-provider-confirmed"},platforms:{x:{status:"published",verified:[{id:"101"}],metricsLastCheck:{observedAt:"2026-09-02T12:00:00.000Z",posts:[{id:"101",status:"observed"}]}}}};
  const ledger={schema:"sorry-tomorrow-social-ledger-v1",baselineExcludedIds:[],releases:{original:withdrawn,"original@replacement":{slug,createdAt:"2026-09-03T12:00:00.000Z",platforms:{x:{status:"published",verified:[{id:"201"}]}}}}};
  const postReads=[],saved=[],batches=[];
  const fetchImpl=async(url,options)=>{
    const target=new URL(url),method=options.method;
    let body;
    if(target.hostname==="api.github.com"){
      assert.equal(target.pathname,`/repos/${accounts.repository}/contents/social-publication-ledger.json`);
      if(method==="GET")body={sha:"ledger-sha",content:Buffer.from(JSON.stringify(ledger)).toString("base64")};
      else{assert.equal(method,"PUT");saved.push(JSON.parse(Buffer.from(JSON.parse(options.body).content,"base64").toString("utf8")));body={content:{sha:`ledger-sha-${saved.length}`}};}
    }else if(target.hostname==="us.i.posthog.com"){
      assert.equal(method,"POST");assert.equal(target.pathname,"/batch/");batches.push(JSON.parse(options.body).batch);body={};
    }else{
      assert.equal(method,"GET");
      if(target.hostname==="api.x.com"&&target.pathname==="/2/users/me")body={data:{id:accounts.xUserId,username:accounts.xHandle}};
      else if(target.hostname==="api.x.com"&&target.pathname.startsWith("/2/tweets/")){
        const id=target.pathname.split("/").at(-1);postReads.push(id);
        if(id==="101"||failure==="deleted")return new Response(JSON.stringify({error:{code:34}}),{status:404});
        if(failure==="provider failure")return new Response(JSON.stringify({error:{code:88}}),{status:503});
        body={data:{id,public_metrics:failure==="missing counts"?{}:{impression_count:0,like_count:0,reply_count:0,retweet_count:0,quote_count:0,bookmark_count:0}}};
      }else if(target.hostname==="graph.facebook.com"&&target.pathname==="/v26.0/me")body={id:accounts.facebookPageId,instagram_business_account:{id:accounts.instagramId}};
      else{assert.equal(target.hostname,"graph.facebook.com");assert.equal(target.pathname,`/v26.0/${accounts.instagramId}`);body={id:accounts.instagramId,username:accounts.instagramHandle};}
    }
    return new Response(JSON.stringify(body));
  };
  const report=await run({root,mode,selected:mode==="metrics"?slug:"",env:{...env,META_PAGE_ACCESS_TOKEN:"meta-test",GITHUB_TOKEN:"github-test",POSTHOG_PROJECT_TOKEN:`phc_${"a".repeat(40)}`,GITHUB_ACTIONS:"true",GITHUB_REPOSITORY:accounts.repository,GITHUB_REF:"refs/heads/main",GITHUB_EVENT_NAME:"schedule",GITHUB_EVENT_PATH:eventPath},fetchImpl});
  return{report,withdrawn,postReads,saved,batches};
}

for(const mode of ["health","metrics"])for(const failure of ["","missing counts","deleted","provider failure"])test(`${mode} skips withdrawn posts and ${failure?`flags active ${failure}`:"reports its healthy replacement"}`,async()=>{
  const {report,withdrawn,postReads,saved,batches}=await runWithdrawnMetricsFixture(mode,failure);
  assert.deepEqual(postReads,["201"]);
  assert.equal(report.status,failure?"attention-required":"passed");
  assert.deepEqual(report.metrics.flatMap(snapshot=>snapshot.posts.map(post=>({id:post.id,status:post.status}))),[{id:"201",status:failure?"unavailable":"observed"}]);
  assert.equal(saved.length,1);assert.deepEqual(saved[0].releases.original,withdrawn);
  assert.deepEqual(batches.flatMap(batch=>batch.map(event=>event.properties.post_id)),["201"]);
});

test("PostHog receives only anonymous aggregate service events, not private provider data",async()=>{
  const snapshots=[{slug:"test",platform:"x",observedAt:new Date().toISOString(),posts:[{id:"102",status:"observed",metrics:{like_count:0,impression_count:null,email:"private@example.com",access_token:"private-canary"}}]}];
  const events=metricEvents(snapshots);assert.equal(events.length,1);assert.equal(events[0].event,"social_post_metrics");assert.equal(events[0].properties.$process_person_profile,false);assert.equal(events[0].properties.like_count,0);assert.equal(events[0].properties.impression_count,null);assert.ok(!JSON.stringify(events).includes("private"));
  let calls=0;
  const result=await reportMetricsToPostHog({snapshots,token:`phc_${"a".repeat(40)}`,fetchImpl:async(url,options)=>{calls++;assert.equal(url,"https://us.i.posthog.com/batch/");assert.equal(options.redirect,"error");assert.equal(options.method,"POST");return new Response("",{status:200});}});
  assert.equal(calls,1);assert.equal(result.events,1);
  await reportMetricsToPostHog({snapshots,token:"phx_private-canary",fetchImpl:async()=>{throw Error("Must not be called");}});
});

test("unknown metrics delivery is never retried or confused with a visitor event",async()=>{
  let calls=0;const snapshots=[{slug:"test",platform:"facebook",observedAt:new Date().toISOString(),posts:[{id:"123_456",status:"observed",metrics:{reactions:2}}]}];
  const result=await reportMetricsToPostHog({snapshots,token:`phc_${"a".repeat(40)}`,fetchImpl:async()=>{calls++;throw Error("private-canary");}});
  assert.equal(result.status,"delivery-unknown-no-retry");assert.equal(calls,1);assert.ok(!JSON.stringify(result).includes("private-canary"));
});

test("legacy private counts are scrubbed from unselected records before any ledger save",async()=>{
  const ledger={data:{releases:{old:{slug:"old",platforms:{x:{status:"published",metrics:[{secret_count:123}]}}}}},save:async()=>{assert.ok(!JSON.stringify(ledger.data).includes("secret_count"));}};
  await collectMetrics({ledger,selected:"another-comic",api:{request:async()=>{throw Error("No request expected");}}});
  assert.equal(ledger.data.releases.old.platforms.x.metrics,undefined);
});

test("all-null provider counts are unavailable and reporting failures cannot stay green",async()=>{
  const ledger={data:{releases:{one:{slug:"one",createdAt:new Date().toISOString(),platforms:{x:{status:"published",verified:[{id:"123",url:"https://x.com/sorrytomorrowco/status/123"}]}}}}},save:async()=>{}};
  const snapshots=await collectMetrics({ledger,api:{request:async()=>({data:{}})}});
  assert.equal(snapshots[0].posts[0].status,"unavailable");
  assert.equal(reportingStatus(snapshots,{status:"accepted-persistence-not-yet-verified"}),"attention-required");
  assert.equal(reportingStatus([{posts:[{status:"observed"}]}],{status:"unavailable"}),"attention-required");
  assert.equal(reportingStatus([{posts:[{status:"observed"}]}],{status:"accepted-persistence-not-yet-verified"}),"passed");
});

test("Facebook uses own-post aggregate insights and records provider publication time",async()=>{
  const id=`${accounts.facebookPageId}_123`;
  const state={status:"published",verified:[{id,url:"https://www.facebook.com/test/posts/123"}]};
  const ledger={data:{releases:{one:{slug:"one",createdAt:new Date().toISOString(),platforms:{facebook:state}}}},save:async()=>{}};
  const api={request:async(platform,method,url)=>{assert.equal(platform,"facebook");assert.equal(method,"GET");return url.includes('/insights?')?{data:[{name:"post_media_view",values:[{value:0}]},{name:"post_reactions_like_total",values:[{value:3}]}]}:{id,created_time:"2026-09-09T20:56:04+0000"};}};
  const result=await collectMetrics({ledger,api});assert.equal(result[0].posts[0].metrics.post_media_view,0);assert.equal(result[0].posts[0].metrics.post_reactions_like_total,3);assert.equal(state.verified[0].publishedAt,"2026-09-09T20:56:04.000Z");
  assert.ok(!JSON.stringify(ledger.data).includes("post_media_view"));
});

test("How to Recognize AI publishes only to Meta and preserves split-panel order", async () => {
  const slug = "how-to-recognize-ai";
  const release = JSON.parse(await readFile("social/releases/" + slug + ".json"));
  const approved = JSON.parse(await readFile("social/approved-releases.json"))[slug];
  const catalog = JSON.parse(await readFile("content/episodes.json"));
  const policy = JSON.parse(await readFile("social/policy.json"));
  validateManifest(release, approved, catalog, policy);
  assert.deepEqual(Object.keys(release.platforms), ["instagram", "facebook"]);
  const entry = { release, manifestSha256: approved.manifestSha256 };
  const ledger = { data: { baselineExcludedIds: [], releases: {} }, save: async () => {} };
  const attempts = [];
  const api = { request: async platform => { attempts.push(platform); throw new Error("offline"); } };
  const results = await executeRelease({ entry, ledger, api, root: process.cwd(), commit, runId: "26", policy });
  assert.deepEqual(results.map(r => r.platform), ["instagram", "facebook"]);
  assert.deepEqual(attempts, ["instagram", "facebook"]);
  const extra = structuredClone(release);
  extra.platforms.x = fixture().release.platforms.x;
  assert.throws(() => validateManifest(extra, approved, catalog, policy));
  release.platforms.instagram.posts[0].media.pop();
  assert.throws(() => validateManifest(release, approved, catalog, policy));
});
