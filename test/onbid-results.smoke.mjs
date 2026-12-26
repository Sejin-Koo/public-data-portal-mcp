// 온비드 입찰결과: 다른 유형으로 분류된 회차 합치기, 원천 낙찰 결손 알림(2026-12-27)
// 실행: DATA_GO_KR_KEY=x node test/onbid-results.smoke.mjs
const item = (no, nm, usg, stat, dt, win) => ({ cltrMngNo: no, onbidCltrNm: nm, cltrUsgLclsCtgrNm: usg, cltrOpbdDt: dt, pbctStatNm: stat, apslEvlAmt: 100, lowstBidPrcIndctCont: 70, scfbAmt: win });
const row = (n, p, dt) => ({ pbancMngNo: n, pbctNo: p, pbctNsq: String(p), cltrOpbdDt: dt, onbidPbancNm: "공고 " + n, exctStatNm: "개찰완료" });
const LIST = { "0001": [row("A", 1, "202610221100")], "0002": [], "0003": [row("B", 1, "202610221100"), row("C", 1, "202610221100")] };
const DTL = {
  A: [{ pbctNo: 1, cltrBidRsltClgList: [item("a1", "아파트", "부동산", "유찰", "202610221100")] }],
  B: [{ pbctNo: 1, cltrBidRsltClgList: [item("b1", "상현동 아파트", "부동산", "낙찰", "202610221100", 72), item("b2", "주식", "권리/증권", "유찰", "202610221100")] }],
  C: [{ pbctNo: 1, cltrBidRsltClgList: [item("c1", "주식", "권리/증권", "낙찰", "202610221100", 90)] }],
  OLD: [{ pbctNo: 1, cltrBidRsltClgList: Array.from({ length: 25 }, (_, i) => item("o" + i, "토지", "부동산", "유찰", "202607091100")) },
        { pbctNo: 2, cltrBidRsltClgList: [item("p1", "토지", "부동산", "낙찰", "202610011100", 80)] }],
};
const won = (no, dt) => ({ cltrMngNo: no, pbctNsq: "1", pbctStatNm: "낙찰", cltrBidEndDt: dt, cltrUsgLclsCtgrNm: "부동산", apslEvlAmt: 100, lowstBidPrcIndctCont: 80 });
const CLTR = { B: [won("b1", "202610211700"), won("b9", "202610211700")], Q: [won("q1", "202610211700")] };
globalThis.fetch = async (u) => {
  if (new URL(String(u)).searchParams.get("pbancMngNo") === "Q" && String(u).includes("RsltDtl"))
    return new Response(JSON.stringify({ header: { resultCode: "22", resultMsg: "LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR" } }), { status: 200, headers: { "content-type": "application/json" } });
  const q = new URL(String(u)).searchParams;
  const rows = String(u).includes("PbancCltrInf") ? CLTR[q.get("pbancMngNo")] || [] : String(u).includes("RsltDtl") ? DTL[q.get("pbancMngNo")] || [] : LIST[q.get("cltrTypeCd")] || [];
  return new Response(JSON.stringify({ header: { resultCode: "00", resultMsg: "OK" }, body: { totalCount: rows.length, items: { item: rows } } }), { status: 200, headers: { "content-type": "application/json" } });
};
process.env.DATA_GO_KR_KEY ||= "x"; process.env.DATA_GO_KR_SERVICE_KEY ||= "x";
const { searchOnbidBidResults: S, searchOnbidNotices: N, missingWins } = await import("../lib/onbid_notice_client.js");
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "  OK  " : "  NG  ") + m); };
const d = await S({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0007" });
const get = (n) => (d.공고 || []).find((g) => g.공고관리번호 === n) || {};
ok(d.ok && d.공고.length === 3 && get("B").회차[0].원천유형분류 === "동산", "동산으로 분류된 회차를 합침");
ok(get("B").물건결과?.length === 1 && get("B").물건결과[0].낙찰가 === 72, "그 회차의 부동산 낙찰만 남김");
ok(get("C").물건결과?.length === 0 && d.낙찰가조회.집계_대상공고분.낙찰건수 === 1, "부동산 없는 회차는 집계에 안 들어감");
const e = await S({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0010" });
ok(e.공고.length === 1 && !e.다른유형으로분류된회차, "압류재산이 아니면 합치지 않음");
const o = await S({ pbancMngNo: "OLD" });
ok(o.원천결손의심?.개찰일 === "2026-07-09" && o.원천결손의심.유찰행 === 25, "낙찰 없는 앞쪽 개찰일을 알림");
ok(missingWins(Array.from({ length: 5 }, () => ({ 개찰일시: "2026-12-24 11:00", 상태: "유찰" }))) === null, "행이 적으면 알리지 않음");
const n = await N({ opbdFrom: "20261022", opbdTo: "20261022", prptDivCd: "0007" });
ok(n.공고.length === 3 && n.공고.filter((g) => g.회차[0].원천유형분류 === "동산").length === 2 && n.upstream호출수 === 3, "공고 목록도 동산으로 분류된 회차를 합침");
DTL.B[0].cltrBidRsltClgList[0].pbctNsq = "1";
const b = await S({ pbancMngNo: "B" });
ok(b.결과에없는낙찰?.건수 === 1 && b.결과에없는낙찰.물건[0].물건관리번호_cltrMngNo === "b9" && b.집계.낙찰건수 === 1, "공고 물건정보에만 있는 낙찰을 알림");
const b2 = await S({ pbancMngNo: "B", opbdFrom: "20261101" });
ok(!b2.결과에없는낙찰, "조회구간 밖의 낙찰은 알리지 않음");
const z = await S({ pbancMngNo: "Q" });
ok(z.ok === false && z.공고상세의_낙찰물건?.length === 1, "결과상세가 막혀도 낙찰 물건 목록은 줌");
console.log(`통과 ${pass} / 실패 ${fail}`); process.exit(fail ? 1 : 0);
