// 공정위 누리집 열람 화면 파서 — 2026-12-19 실측 구조(닫히지 않은 caption, 숨은 열, 주석 칸)
import { parseView, parseList } from "../lib/ftc_web.js";
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log("FAIL", m); } };
const view = `<select name="selFirHistory" id="selFirHistory"><option value="">최근 3년 정보공개서</option><option value="A">메가(2026.11.06)(공개)</option><option value="B">메가(2026.09.01)</option></select>
<div class="box_flip"><h4><a href="#">가맹본부의 일반 현황</a></h4><div class="box_flop">
<h6>가맹본부 재무상황<span class="unit">단위: (<font>천원</font>)</span></h6>
<table class="table"><caption>재무 표</caption><thead><!-- <tr><th>숨김</th></tr> --></thead><tbody>
<tr><th>연도</th><!--<th>작성여부</th>--><th>자산</th><th>매출액</th></tr>
<tr><td>2025</td><!-- <td>x</td> --><td>318,775,310</td><td>646,935,915</td></tr></tbody></table></div></div>
<div class="box_flip"><h4><a href="#">가맹본부의 가맹사업 현황</a></h4><div class="box_flop">
<h6>가맹점 및 직영점 현황 <span class="unit">단위 (개)</span></h6>
<table><thead><tr><th rowspan="2">지역</th><th colspan="3">2025년</th><th colspan="3" style="display: none;">2022년</th></tr></thead>
<tbody><tr><td>전체</td><td><input type="hidden" value="2025"/> 4,016 </td><td>3,969</td><td>47</td></tr></tbody></table>
<h6>가맹점사업자의 평균 매출액 및 면적(3.3㎡)당 매출액<span class="unit">단위: (개,<font>천원</font>)</span></h6>
<table class="table"><caption>평균매출 표로 … 있습니다. <colgroup><col></colgroup><thead><tr><th rowspan="2">지역</th><th colspan="3">2025년</th></tr><tr><th>가맹점수</th><th>평균매출액</th><th>면적당</th></tr></thead>
<tbody><tr><td>전체</td><td> 3,969 </td><td>412,874</td><td>23,688</td></tr></tbody></table>
</div></div>`;
const v = parseView(view);
ok(v.history.length === 2 && /공개/.test(v.history[0]), "이력");
ok(v.sections.length === 2, `구분 ${v.sections.length}`);
const fin = v.sections[0].표[0];
ok(/재무상황/.test(fin.제목) && fin.행.includes("2025 | 318,775,310 | 646,935,915"), "재무 — 주석 칸 빠짐 " + JSON.stringify(fin.행));
ok(!fin.행.some((l) => /숨김|작성여부/.test(l)), "주석 처리된 머리 제외");
const cnt = v.sections[1].표[0];
ok(cnt.행[0] === "지역 | 2025년", "숨은 열 제외 " + cnt.행[0]);
const avg = v.sections[1].표[1];
ok(avg && avg.행.some((l) => l === "전체 | 3,969 | 412,874 | 23,688"), "닫히지 않은 caption 표도 읽음 " + JSON.stringify(avg));
const list = `<table><tbody><tr><td>1</td><td><a href="javascript:void(0);" onclick="fn_moveUrl('/mnu/00013/program/userRqst/view.do?encFirMstSn=', '7prz+2w==')">(주)엠지씨글로벌</a></td><td><a>메가엠지씨커피(MEGA MGC COFFEE)</a></td><td>김대영</td><td>20160628</td><td> 2016.07.13 </td><td>커피</td></tr></tbody></table>`;
const l = parseList(list);
ok(l.rows.length === 1 && l.rows[0]._enc === "7prz+2w==" && l.rows[0].등록번호 === "20160628" && l.rows[0].최초등록일 === "2016.07.13", "목록 " + JSON.stringify(l.rows[0]));
console.log(`ftc-web ${pass}/${pass + fail}`);
if (fail) process.exit(1);
