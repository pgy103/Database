# 회사 규정 챗봇 & 자기소개 사이트

Supabase와 Gemini API로 만든 웹앱 두 가지를 담은 저장소입니다.

| 앱 | 페이지 | 설명 |
|---|---|---|
| 회사 규정 관리 | `index.html` | 담당자로 로그인하면 자기에게 배정된 규정만 보고 수정할 수 있습니다 |
| 회사 규정 챗봇 | `chat.html` | 회사 규정에 대해 질문하면 등록된 규정을 찾아 근거 조항과 함께 답합니다 (로그인 필요) |
| 자기소개 사이트 | `about/index.html` | DB에 저장한 소개 내용을 보여 주고, 같은 내용으로 방문자 질문에 답하는 챗봇이 있습니다 (로그인 불필요) |

> ⚠️ 규정 앱의 사용자와 규정은 모두 **테스트용으로 지어낸 데이터**입니다. 자기소개 사이트의 항목 중 `is_example`이 `true`인 항목도 예시 데이터이며, 페이지와 챗봇에서 "예시"로 표시됩니다.

---

# 1. 회사 규정 관리 & 규정 챗봇

## 주요 기능

| 기능 | 설명 |
|---|---|
| 로그인 | Supabase Auth (이메일 + 비밀번호) |
| 담당자별 권한 | RLS 정책으로 담당자는 자기 규정만 조회·수정할 수 있고, 다른 담당자에게 규정을 넘길 수도 없습니다 |
| 규정 임베딩 | Gemini `gemini-embedding-2` (768차원)로 규정 제목과 내용을 임베딩해 pgvector에 저장합니다 |
| 의미 검색 | 질문 임베딩과 코사인 유사도로 관련 규정을 찾습니다 (HNSW 인덱스) |
| 챗봇 답변 | 검색한 규정만 근거로 Gemini가 답하고 근거 규정과 조항을 밝힙니다. 규정에 없는 내용은 "찾을 수 없습니다"라고 답합니다 |
| 카테고리 질문 | "보안 규정 설명해줘"처럼 카테고리를 언급하면 그 카테고리 규정을 모두 근거로 사용합니다 |

## 데이터베이스

```
category                 data                              auth.users
─────────                ─────────────────────             ──────────
id          ◄────────────  category_id                      id
title (unique)             user_id  ──────────────────────►  email
                           title, content
                           embedding vector(768)
```

| 테이블 | 설명 |
|---|---|
| `category` | 규정 카테고리 (보안규정, 인사규정, 행정규정) |
| `data` | 규정. 카테고리와 담당자(`user_id`)가 연결되고, `embedding`에 임베딩 벡터가 저장됩니다 |

- `data`의 제목이나 내용이 바뀌면 트리거가 `embedding`을 비웁니다. 이후 `embed-data` 함수를 호출하면 다시 임베딩됩니다.
- `match_data()` 검색 함수는 `service_role`만 실행할 수 있습니다. 브라우저에서 직접 호출할 수 없고 `chat` 함수를 통해서만 사용됩니다.

### RLS 정책

| 테이블 | 대상 | 권한 |
|---|---|---|
| `data` | 로그인 사용자 | 본인이 담당한 규정만 `select`, `update` |
| `category` | 로그인 사용자 | 전체 `select` |

로그인하지 않은 사용자(`anon`)는 아무것도 볼 수 없습니다. 챗봇은 서버(Edge Function)에서 전체 규정을 검색하므로, 로그인한 사용자라면 누구나 모든 규정에 대해 질문할 수 있습니다.

---

# 2. 자기소개 사이트 & 소개 챗봇

## 주요 기능

| 기능 | 설명 |
|---|---|
| DB 기반 페이지 | 이름, 소개, 기술, 경력, 학력, 프로젝트, 자격증, 관심사, FAQ, 연락처를 `profile`·`profile_item` 테이블에서 불러와 그립니다 |
| 예시 표시 | `is_example`이 `true`인 항목에는 "예시" 배지와 상단 안내 문구가 표시됩니다 |
| 공개 여부 | `profile_item.is_published`를 `false`로 바꾸면 페이지와 챗봇에서 숨겨집니다 |
| 소개 챗봇 | 소개 내용만 근거로 답하고, 소개에 없는 내용은 지어내지 않습니다. 관련 없는 요청(코드 작성 등)은 거절합니다 |
| 예시 안내 | 챗봇이 예시 항목을 말할 때는 "(예시)"라고 밝힙니다 |
| 로그인 불필요 | 누구나 사용할 수 있고, 방문자당 **하루 10회**로 질문을 제한합니다 (한국 시간 기준 매일 초기화) |
| 개인정보 보호 | 방문자 IP는 저장하지 않고 비밀 salt와 함께 SHA-256 해시로만 기록합니다 |
| 실패 시 복구 | 답변 생성에 실패한 질문은 횟수에서 차감하지 않습니다 |

## 데이터베이스

| 테이블 | 설명 | 접근 권한 |
|---|---|---|
| `profile` | 기본 정보 1행 (이름, 한 줄 소개, 자기소개, 지역, 아바타 이모지, GitHub·블로그·이메일) | 누구나 조회 |
| `profile_item` | 소개 항목. `kind`로 구분: `skill`, `experience`, `education`, `project`, `certificate`, `interest`, `faq` | 공개 항목(`is_published`)만 누구나 조회 |
| `chat_usage` | 방문자(IP 해시)별 하루 질문 수 | 정책 없음, 서버(`service_role`)만 사용 |

- `consume_chat_quota()`는 사용량을 1 늘리고, 한도에 도달하면 늘리지 않고 거절합니다. `refund_chat_quota()`는 실패한 질문의 사용량을 되돌립니다. 둘 다 `service_role`만 실행할 수 있습니다.
- `profile_section`은 첫 번째 버전에서 쓰던 테이블로, 지금은 사용하지 않습니다.

## 소개 내용 바꾸기

Supabase 대시보드의 **Table Editor**에서 `profile`과 `profile_item`을 직접 수정합니다. 예시 항목을 실제 내용으로 바꿨다면 `is_example`을 `false`로 바꾸세요. 변경 내용은 페이지와 챗봇에 바로 반영되며, 다시 배포하거나 임베딩할 필요가 없습니다.

---

# 공통

## 구조

```
.
├── index.html                      # 규정 관리 페이지 (로그인, 내 규정 조회·수정)
├── chat.html                       # 규정 챗봇 페이지
├── about/
│   └── index.html                  # 자기소개 사이트 + 소개 챗봇
└── supabase/
    ├── migrations/                 # DB 스키마 (적용 순서대로)
    │   ├── ..._create_data_table.sql
    │   ├── ..._create_category_and_link_data.sql
    │   ├── ..._add_user_id_to_data.sql
    │   ├── ..._data_owner_rls_policies.sql
    │   ├── ..._add_embedding_to_data.sql
    │   ├── ..._add_match_data_function.sql
    │   ├── ..._create_profile_and_chat_quota.sql   # profile_section(구버전), chat_usage, 사용량 함수
    │   ├── ..._add_refund_chat_quota.sql
    │   └── ..._create_profile_tables.sql           # profile, profile_item
    ├── seed.sql                    # 규정 앱 테스트 사용자 3명 + 규정 9개
    └── functions/
        ├── embed-data/index.ts     # 임베딩이 비어 있는 규정을 Gemini로 임베딩
        ├── chat/index.ts           # 규정 챗봇: 질문 임베딩 → 규정 검색 → 답변 생성
        └── profile-chat/index.ts   # 소개 챗봇: 사용량 확인 → 소개 내용으로 답변 생성
```

## 설치 및 실행

### 1. Supabase 프로젝트 준비

[Supabase CLI](https://supabase.com/docs/guides/cli)로 프로젝트에 연결하고 마이그레이션을 적용합니다.

```bash
supabase link --project-ref <프로젝트-ref>
supabase db push
```

규정 앱 테스트 데이터가 필요하면 `supabase/seed.sql`을 SQL Editor에서 실행합니다. 자기소개 내용은 시드 파일이 없으므로 Table Editor에서 `profile` 1행과 `profile_item` 항목을 직접 추가합니다.

### 2. Gemini API 키 등록

[Google AI Studio](https://aistudio.google.com/apikey)에서 API 키를 발급받아 Edge Function 비밀값으로 등록합니다.

```bash
supabase secrets set GEMINI_API_KEY=<발급받은-키>
```

또는 Supabase 대시보드의 **Edge Functions → Secrets**에서 등록할 수 있습니다.

| 비밀값 | 필수 | 설명 |
|---|---|---|
| `GEMINI_API_KEY` | ✅ | Gemini API 키 |
| `GEMINI_CHAT_MODEL` | | 답변 모델 목록 (쉼표 구분, 앞에서부터 시도). 기본값: `gemini-3.8-flash,gemini-3.7-flash,gemini-3.5-flash-lite` |

### 3. Edge Function 배포

```bash
supabase functions deploy embed-data
supabase functions deploy chat --no-verify-jwt          # 함수 안에서 직접 로그인 사용자를 확인합니다
supabase functions deploy profile-chat --no-verify-jwt  # 로그인 없이 사용 (하루 10회 제한)
```

### 4. 규정 임베딩

임베딩이 비어 있는 규정을 임베딩합니다. 규정을 수정한 뒤에도 다시 호출하세요.

```bash
curl -X POST https://<프로젝트-ref>.supabase.co/functions/v1/embed-data \
  -H "Authorization: Bearer <anon-key>"
```

### 5. 웹페이지 열기

`index.html`, `chat.html`, `about/index.html`에서 `SUPABASE_URL`, `SUPABASE_KEY`(공개용 publishable key)를 내 프로젝트 값으로 바꾼 뒤 브라우저로 엽니다. 별도의 빌드 과정은 없습니다.

```bash
open index.html         # 규정 관리
open chat.html          # 규정 챗봇
open about/index.html   # 자기소개 사이트
```

## 테스트 계정 (규정 앱)

`seed.sql`이 만드는 계정입니다. 비밀번호는 모두 `Test1234!`입니다.

| 이메일 | 담당 카테고리 |
|---|---|
| security@example.com | 보안규정 |
| hr@example.com | 인사규정 |
| admin@example.com | 행정규정 |

## 보안 참고 사항

- 페이지에 들어 있는 키는 브라우저 공개용 키입니다. 실제 접근 권한은 서버의 RLS 정책으로 제어됩니다.
- 테스트 계정 비밀번호가 이 문서와 로그인 화면에 공개되어 있습니다. **실제 데이터를 넣기 전에** 테스트 계정을 삭제하거나 비밀번호를 바꾸고, 로그인 화면의 안내 문구를 지우세요.
- Gemini API 키는 Edge Function 비밀값으로만 보관하고 코드나 저장소에 넣지 마세요.
- 소개 챗봇은 누구나 쓸 수 있으므로 Gemini 사용량이 늘 수 있습니다. 하루 횟수는 `profile-chat` 함수의 `DAILY_LIMIT`으로 바꿀 수 있습니다. IP 기준 제한이라 VPN 등으로 우회할 수 있다는 점도 참고하세요.
- `profile`과 `profile_item`은 누구나 읽을 수 있습니다. 공개하고 싶지 않은 정보는 넣지 마세요.

## 기술 스택

- **프론트엔드**: HTML, CSS, JavaScript, [supabase-js](https://supabase.com/docs/reference/javascript)
- **백엔드**: Supabase (Postgres, Auth, RLS, pgvector, Edge Functions)
- **AI**: Gemini API (`gemini-embedding-2` 임베딩, Gemini Flash 계열 답변 생성. 1순위 모델을 쓸 수 없으면 다음 모델로 자동 전환)
