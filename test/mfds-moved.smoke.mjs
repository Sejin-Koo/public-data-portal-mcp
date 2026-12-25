// 식약처가 서비스 번호를 올려 옛 주소가 폐기(12)됐을 때 새 주소를 찾아 쓰는지(네트워크 없이). 실행: node test/mfds-moved.smoke.mjs
process.env.DATA_PORTAL_KEY = process.env.DATA_PORTAL_KEY || "test";
const m = await import("../lib/onbid_mfds_client.js");
let pass = 0, fail = 0, calls = [];
const ok = (c, msg) => { if (c) pass++; else { fail++; console.log("FAIL", msg); } };
const gone = { OpenAPI_ServiceResponse: { cmmMsgHeader: { returnReasonCode: "12", errMsg: "NO_OPENAPI_SERVICE_ERROR" } } };
const good = { header: { resultCode: "00", resultMsg: "NORMAL SERVICE." }, body: { totalCount: 1, pageNo: 1, numOfRows: 10, items: [{ ITEM_NAME: "가" }] } };
let live = "/DrugPrdtPrmsnInfoService09/getDrugPrdtPrmsnInq09";
globalThis.fetch = async (u) => { const p = new URL(String(u)).pathname; calls.push(p); return new Response(JSON.stringify(p.endsWith(live) ? good : gone), { status: p.endsWith(live) ? 200 : 400 }); };
let r = await m.searchDrugPermissionList({ itemName: "가" });
ok(r.ok && r.items.length === 1, "새 주소를 찾아야 함 " + JSON.stringify(r).slice(0, 200));
calls = []; r = await m.searchDrugPermissionList({ itemName: "가" });
ok(r.ok && calls.length === 1, "찾은 주소를 기억해야 함 " + calls.length);
live = "/none"; r = await m.searchDrugIngredients({ productName: "가" });
ok(!r.ok && /조회 실패입니다/.test(r.resultMsg), "못 찾으면 '없음'이 아니라 실패라고 알려야 함 " + r.resultMsg);
console.log(`통과 ${pass} / 실패 ${fail}`);
process.exit(fail ? 1 : 0);
