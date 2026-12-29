// 공고상세: 공매공고문을 볼 수 있는 온비드 화면 주소(2026-12-29 — 원천 첨부 목록에 '공고문' 칸 파일이 빠짐)
// 실행: DATA_GO_KR_KEY=x node test/onbid-notice-page.smoke.mjs
const calls = [];
let cltr = [{ cltrMngNo: "2026-1", onbidCltrno: 2088996, pbctCdtnNo: 6316397, cltrUsgLclsCtgrNm: "부동산" }];
globalThis.fetch = async (u) => {
  calls.push(String(u));
  const rows = String(u).includes("PbancCltrInf") ? cltr : [{ onbidPbancNo: 917960, onbidPbancNm: "공고", prptDivNm: "기타일반재산", pbctNo: 10128369, atchFileList: [{ btbdAtchFileNm: "매매계약서.hwp", urlAdr: "https://x/8" }] }];
  return new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "OK" }, body: { totalCount: rows.length, items: { item: rows } } }), { status: 200, headers: { "content-type": "application/json" } });
};
process.env.DATA_GO_KR_KEY ||= "x"; process.env.DATA_GO_KR_SERVICE_KEY ||= "x";
const { getOnbidNoticeDetail: G } = await import("../lib/onbid_notice_client.js");
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m); };
const want = "https://www.onbid.co.kr/op/cltrpbancinf/cltrdtl/CltrDtlController/mvmnCltrDtl.do?cltrScrnGrpCd=0001&cltrPrptDivCd=0005&onbidCltrno=2088996&onbidPbancNo=917960&pbctNo=10128369&pbctCdtnNo=6316397";
let d = await G({ pbancMngNo: "A", sections: ["공고"] });
ok(d.공고.온비드화면 === want && d.upstream호출수 === 2 && !d.물건, "공고만 물어도 화면 주소를 만들고 물건 목록은 싣지 않음: " + d.공고.온비드화면);
ok(/fetch_page\(links=true\)/.test(d.공고.공고문파일안내) && d.공고.첨부.length === 1, "공고문이 빠진 목록임을 알림");
calls.length = 0; d = await G({ pbancMngNo: "A" });
ok(d.공고.온비드화면 === want && calls.length === 2 && d.물건.물건수 === 1, "물건도 물으면 추가 호출 없음");
cltr = []; d = await G({ pbancMngNo: "A", sections: ["공고"] });
ok(d.ok && d.공고.온비드화면 === null && /'공고문 없음'으로 쓰지 마세요/.test(d.공고.공고문파일안내), "물건이 없으면 주소 없이 안내만");
console.log(`${pass} 통과 / ${fail} 실패`); process.exit(fail ? 1 : 0);
