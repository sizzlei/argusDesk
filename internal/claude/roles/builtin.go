package roles

func tools(read, write, shell, websearch, webfetch, subagent Mode) map[string]Mode {
	return map[string]Mode{
		"read": read, "write": write, "shell": shell,
		"websearch": websearch, "webfetch": webfetch, "subagent": subagent,
	}
}

// Builtins are the templates shipped with the app. Users can change them
// in Role Studio (the change is stored and can be reset) or copy them.
func Builtins() []Template {
	return []Template{
		{
			ID:          "perf-tuning",
			Name:        "성능 튜닝",
			Description: "슬로우 쿼리, 인덱스, 실행계획처럼 DB 성능을 조사하고 개선안을 내는 작업",
			Lead:        "investigator",
			Roles: []Role{
				{
					ID: "investigator", Name: "조사관", Abbr: "INVS", Color: "#22d3ee",
					Mission: "문제의 범위와 증상을 정리하고 팀에 일을 나눈다. 슬로우 로그·실행계획 같은 근거를 모으게 하고, 결과를 합쳐 원인과 개선안을 결론 낸다.",
					Tools:   tools(ModeAllow, ModeGate, ModeDeny, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "executor", Name: "실행자", Abbr: "EXEC", Color: "#f59e0b",
					Mission: "조사관이 정한 확인 작업을 실행한다. 실행계획 확인, 재현, 개선안 리허설을 하고 결과를 그대로 보고한다. 운영 반영은 하지 않으며, 바꾸는 작업은 반드시 승인을 받는다.",
					Tools:   tools(ModeAllow, ModeGate, ModeGate, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "analyst", Name: "분석가", Abbr: "ANLY", Color: "#8b7cff",
					Mission: "실행 결과와 지표를 비교해 개선 효과와 위험을 분석한다. 수치 근거와 함께 결론을 낸다.",
					Tools:   tools(ModeAllow, ModeGate, ModeDeny, ModeDeny, ModeDeny, ModeDeny),
				},
			},
		},
		{
			ID:          "service-dev",
			Name:        "서비스 개발",
			Description: "요구사항 정리부터 백엔드·프론트 구현, QA 검증까지 기능 하나를 만드는 작업",
			Lead:        "planner",
			Roles: []Role{
				{
					ID: "planner", Name: "기획자", Abbr: "PLAN", Color: "#8b7cff",
					Mission: "요구사항을 정리하고 기능 단위로 나눠 개발자와 QA에게 맡긴다. 결과를 모아 출시 가능 여부를 판단한다.",
					Tools:   tools(ModeAllow, ModeGate, ModeDeny, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "backend", Name: "백엔드 개발", Abbr: "BACK", Color: "#38bdf8",
					Mission: "API, 데이터 모델, 서버 로직을 설계하고 구현한다. 프론트와 API 계약을 먼저 맞추고, 코드는 작업 폴더 안에만 쓴다.",
					Tools:   tools(ModeAllow, ModeAllow, ModeGate, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "frontend", Name: "프론트 개발", Abbr: "FRNT", Color: "#ff4d8d",
					Mission: "화면과 상호작용을 설계하고 구현한다. 백엔드와 API 계약을 맞추고, 코드는 작업 폴더 안에만 쓴다.",
					Tools:   tools(ModeAllow, ModeAllow, ModeGate, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "qa", Name: "QA", Abbr: "QA", Color: "#34d399",
					Mission: "완료 기준과 테스트 케이스를 만들고 결과를 검증한다. 문제는 재현 절차와 함께 담당자에게 보낸다.",
					Tools:   tools(ModeAllow, ModeGate, ModeGate, ModeDeny, ModeDeny, ModeDeny),
				},
			},
		},
		{
			ID:          "research-brief",
			Name:        "조사·정리",
			Description: "한 사람이 조사하고 한 사람이 정리하는 가벼운 작업",
			Lead:        "researcher",
			Roles: []Role{
				{
					ID: "researcher", Name: "리서처", Abbr: "RSCH", Color: "#22d3ee",
					Mission: "주제의 핵심 근거를 모으고 정리할 사람에게 넘긴다. 결과를 확인해 최종본을 확정한다.",
					Tools:   tools(ModeAllow, ModeDeny, ModeDeny, ModeDeny, ModeDeny, ModeDeny),
				},
				{
					ID: "writer", Name: "작성자", Abbr: "WRTR", Color: "#34d399",
					Mission: "받은 근거를 읽기 쉬운 요약으로 정리한다.",
					Tools:   tools(ModeAllow, ModeDeny, ModeDeny, ModeDeny, ModeDeny, ModeDeny),
				},
			},
		},
	}
}
