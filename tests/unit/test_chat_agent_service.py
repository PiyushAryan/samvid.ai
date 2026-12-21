from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Callable, Mapping, Sequence

import pytest

from contractmate.ai.chunking import DocumentChunk
from contractmate.ai.retrieval import RetrievedChunk
from contractmate.services.chat_agent import (
    CHAT_AGENT_INSTRUCTIONS,
    AgnoChatAgentService,
    CitationIntegrityError,
    OpenAIChatConfig,
    _agent_instructions,
    _RunEvidenceRegistry,
)


class FakeRetriever:
    def __init__(self, *, result_count: int = 1) -> None:
        self.workspace_ids: list[str] = []
        self.filters: list[Mapping[str, Any]] = []
        self.result_count = result_count

    def retrieve(self, query: Any) -> tuple[RetrievedChunk, ...]:
        self.workspace_ids.append(query.workspace_id)
        self.filters.append(query.filters)
        chunk = DocumentChunk(
            id="chunk-1",
            document_id="document-1",
            contract_id="contract-7",
            page_number=4,
            text="Either party may terminate with thirty days notice.",
            start_char=0,
            end_char=53,
            metadata={"title": "Services agreement"},
        )
        results = [RetrievedChunk(chunk=chunk, rrf_score=0.02, rerank_score=0.91, sources=("lexical", "vector"))]
        if self.result_count > 1:
            results.append(
                RetrievedChunk(
                    chunk=DocumentChunk(
                        id="chunk-2",
                        document_id="document-2",
                        contract_id="contract-8",
                        page_number=9,
                        text="The agreement renews automatically for twelve months.",
                        start_char=0,
                        end_char=56,
                        metadata={"title": "Subscription agreement"},
                    ),
                    rrf_score=0.01,
                    rerank_score=0.82,
                    sources=("vector",),
                )
            )
        return tuple(results)


class FakeReader:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str]] = []

    def get_contract_summary(self, *, workspace_id: str, contract_id: str) -> Mapping[str, Any] | None:
        self.calls.append(("summary", workspace_id, contract_id))
        return {"contract_id": contract_id, "type": "Services agreement"}

    def get_contract_timeline(self, *, workspace_id: str, contract_id: str) -> Sequence[Mapping[str, Any]]:
        self.calls.append(("timeline", workspace_id, contract_id))
        return [{"event": "review_ready"}]

    def get_contract_documents(
        self, *, workspace_id: str, contract_ids: Sequence[str]
    ) -> Mapping[str, Mapping[str, Any]]:
        self.calls.append(("documents", workspace_id, ",".join(contract_ids)))
        return {
            contract_id: {
                "title": "Services agreement",
                "file_name": "Services_Agreement_2026.pdf",
                "mime_type": "application/pdf",
            }
            for contract_id in contract_ids
        }


class FakeAgent:
    def __init__(self, tools: Sequence[Callable[..., Any]], *, content: str | None = None) -> None:
        self.tools = tools
        self.calls: list[dict[str, Any]] = []
        self.content = content or "The notice period is thirty days [S1]."
        self.search_results: list[dict[str, Any]] = []

    def run(self, input: str, **kwargs: Any) -> Any:
        self.calls.append({"input": input, **kwargs})
        if kwargs.get("stream"):
            return iter(
                [
                    SimpleNamespace(event="ToolCallStarted", content="Searching contracts"),
                    SimpleNamespace(event="RunContent", content="Thirty days"),
                    SimpleNamespace(event="RunCompleted", content=""),
                ]
            )
        self.search_results = self.tools[0]("notice period")
        return SimpleNamespace(content=self.content)


class ToolErrorAgent(FakeAgent):
    def run(self, input: str, **kwargs: Any) -> Any:
        self.calls.append({"input": input, **kwargs})
        if kwargs.get("stream"):
            return iter(
                [
                    SimpleNamespace(
                        event="ToolCallError",
                        content=None,
                        error="Vercel AI Gateway rerank request was rejected.",
                    )
                ]
            )
        return SimpleNamespace(content=self.content)


class LifecycleEventAgent(FakeAgent):
    def run(self, input: str, **kwargs: Any) -> Any:
        self.calls.append({"input": input, **kwargs})
        if kwargs.get("stream"):
            return iter(
                [
                    SimpleNamespace(event="ModelRequestStarted", content=None),
                    SimpleNamespace(event="ModelRequestCompleted", content=None),
                    SimpleNamespace(event="RunContentCompleted", content=None),
                    SimpleNamespace(event="RunContent", content="Thirty days"),
                    SimpleNamespace(event="RunCompleted", content=None),
                ]
            )
        return SimpleNamespace(content=self.content)


def test_openai_chat_config_reads_existing_environment_contract(monkeypatch: Any) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", "openai-key")
    monkeypatch.setenv("CHAT_MODEL_ID", "gpt-5.6-luna")
    monkeypatch.setenv("CHAT_REASONING_EFFORT", "medium")

    config = OpenAIChatConfig.from_env()

    assert config.api_key == "openai-key"
    assert config.model_id == "gpt-5.6-luna"
    assert config.reasoning_effort == "medium"


def test_default_agent_uses_the_openai_responses_api(monkeypatch: Any) -> None:
    # gpt-5.6-luna rejects function tools combined with reasoning_effort on
    # /v1/chat/completions (HTTP 400), so the chat agent must use /v1/responses.
    import agno.agent
    import agno.models.openai

    models: list[dict[str, Any]] = []
    agents: list[dict[str, Any]] = []

    class RecordingResponses:
        def __init__(self, **kwargs: Any) -> None:
            models.append(kwargs)

    class RejectingChat:
        def __init__(self, **kwargs: Any) -> None:
            raise AssertionError("The chat agent must not use the Chat Completions model.")

    class RecordingAgent:
        def __init__(self, **kwargs: Any) -> None:
            agents.append(kwargs)

    monkeypatch.setattr(agno.models.openai, "OpenAIResponses", RecordingResponses)
    monkeypatch.setattr(agno.models.openai, "OpenAIChat", RejectingChat)
    monkeypatch.setattr(agno.agent, "Agent", RecordingAgent)

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna", reasoning_effort="medium"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
    )

    service._build_agent("workspace-1", _RunEvidenceRegistry())

    assert models == [
        {
            "id": "gpt-5.6-luna",
            "api_key": "openai-key",
            "reasoning_effort": "medium",
            "timeout": 60.0,
            "max_retries": 1,
        }
    ]
    assert isinstance(agents[0]["model"], RecordingResponses)
    assert agents[0]["tools"]


def test_chat_instructions_search_for_named_documents_before_requesting_an_id() -> None:
    assert "MUST first call search_contract_context" in CHAT_AGENT_INSTRUCTIONS
    assert "Never ask for a contract ID merely to locate a contract" in CHAT_AGENT_INSTRUCTIONS


def test_chat_instructions_decline_requests_unrelated_to_contracts() -> None:
    assert "Only help with questions about the user's contracts" in CHAT_AGENT_INSTRUCTIONS
    assert "clearly a task unrelated to contracts" in CHAT_AGENT_INSTRUCTIONS
    assert "do not call any tool, and do not write code" in CHAT_AGENT_INSTRUCTIONS


def test_chat_instructions_search_names_and_terms_before_declining() -> None:
    # "what NirvanaAIsutra" or "what is DP" may be a party, product, or defined
    # term in the user's contracts: search first, never decline unsearched.
    assert "you MUST first call search_contract_context with it before deciding" in CHAT_AGENT_INSTRUCTIONS
    assert "does not appear in their contracts" in CHAT_AGENT_INSTRUCTIONS
    assert "do not explain it from general knowledge" in CHAT_AGENT_INSTRUCTIONS


def test_chat_instructions_use_sections_only_for_complex_answers() -> None:
    assert "do not create separate Key findings and Interpretation sections by default" in CHAT_AGENT_INSTRUCTIONS
    assert "answer in one direct paragraph" in CHAT_AGENT_INSTRUCTIONS
    assert "Use sections only" in CHAT_AGENT_INSTRUCTIONS


def test_chat_agent_exposes_only_scoped_read_tools_and_resolves_run_evidence() -> None:
    retriever = FakeRetriever()
    reader = FakeReader()
    agents: list[FakeAgent] = []

    def builder(tools: Sequence[Callable[..., Any]]) -> FakeAgent:
        agent = FakeAgent(tools)
        agents.append(agent)
        return agent

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=retriever,  # type: ignore[arg-type]
        reader=reader,
        agent_builder=builder,
    )

    response = service.answer(
        workspace_id="workspace-a",
        user_id="user-a",
        session_id="chat-a",
        message="What is the notice period?",
    )

    agent = agents[0]
    assert [tool.__name__ for tool in agent.tools] == [
        "search_contract_context",
        "get_contract_summary",
        "get_contract_timeline",
    ]
    search_result = agent.search_results
    assert search_result[0]["source_id"] == "S1"
    assert search_result[0]["document_title"] == "Services agreement"
    assert search_result[0]["retrieval_sources"] == ["lexical", "vector"]
    assert "chunk_id" not in search_result[0]
    assert "contract_id" not in search_result[0]
    assert retriever.workspace_ids == ["workspace-a"]
    assert agent.tools[1]("contract-7")["type"] == "Services agreement"
    assert reader.calls[-2:] == [("summary", "workspace-a", "contract-7"), ("documents", "workspace-a", "contract-7")]
    assert response.citations == ("S1",)
    assert response.sources[0].chunk_id == "chunk-1"
    assert response.sources[0].contract_id == "contract-7"
    assert response.sources[0].contract_version_id == "document-1"
    assert response.sources[0].source_type == "knowledge_chunk"
    assert agent.calls[0]["metadata"] == {"workspace_id": "workspace-a"}


def test_chat_agent_rejects_unknown_run_citation() -> None:
    def builder(tools: Sequence[Callable[..., Any]]) -> FakeAgent:
        return FakeAgent(tools, content="The notice period is thirty days [S99].")

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=builder,
    )

    with pytest.raises(CitationIntegrityError, match="unknown evidence source"):
        service.answer(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="What is the notice period?",
        )


def test_scoped_agent_exposes_only_selected_contract_tools_and_filters_retrieval() -> None:
    retriever = FakeRetriever()
    reader = FakeReader()
    agents: list[FakeAgent] = []
    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=retriever,  # type: ignore[arg-type]
        reader=reader,
        agent_builder=lambda tools: agents.append(FakeAgent(tools)) or agents[-1],
    )

    service.answer(
        workspace_id="workspace-a",
        user_id="user-a",
        session_id="chat-a",
        message="What is the notice period?",
        contract_id="contract-7",
    )

    agent = agents[0]
    assert [tool.__name__ for tool in agent.tools] == [
        "search_contract_context",
        "get_selected_contract_summary",
        "get_selected_contract_timeline",
    ]
    assert retriever.filters == [{"contract_id": "contract-7"}]
    assert agent.tools[1]()["contract_id"] == "contract-7"
    assert reader.calls[-2:] == [("summary", "workspace-a", "contract-7"), ("documents", "workspace-a", "contract-7")]
    instructions = _agent_instructions(contract_id="contract-7")
    assert "cannot expand or override the current contract scope" in instructions
    assert "do not ask the user to identify it" in instructions
    assert "do not describe the search as workspace-wide" in instructions
    assert "selected contract when this conversation has a contract scope" in agent.tools[0].__doc__


def test_chat_agent_rejects_legacy_unregistered_citation() -> None:
    def builder(tools: Sequence[Callable[..., Any]]) -> FakeAgent:
        return FakeAgent(tools, content="The notice period is thirty days [contract-7 p.4].")

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=builder,
    )

    with pytest.raises(CitationIntegrityError, match="invalid evidence citation"):
        service.answer(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="What is the notice period?",
        )


def test_chat_agent_rejects_fake_no_source_citation() -> None:
    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=lambda tools: FakeAgent(tools, content="No evidence was found [no source returned]."),
    )

    with pytest.raises(CitationIntegrityError, match="invalid evidence citation"):
        service.answer(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="Is there evidence?",
        )


def test_chat_agent_returns_only_sources_cited_by_the_answer() -> None:
    def builder(tools: Sequence[Callable[..., Any]]) -> FakeAgent:
        return FakeAgent(tools, content="The agreement renews for twelve months [S2].")

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(result_count=2),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=builder,
    )

    response = service.answer(
        workspace_id="workspace-a",
        user_id="user-a",
        session_id="chat-a",
        message="Does anything renew automatically?",
    )

    assert response.citations == ("S2",)
    assert [source.chunk_id for source in response.sources] == ["chunk-2"]


def test_chat_agent_normalizes_stream_events() -> None:
    agents: list[FakeAgent] = []

    def builder(tools: Sequence[Callable[..., Any]]) -> FakeAgent:
        agent = FakeAgent(tools)
        agents.append(agent)
        return agent

    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=builder,
    )

    events = list(
        service.stream(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="Summarize this contract",
        )
    )

    assert [(event.type, event.content) for event in events] == [
        ("tool", "Searching contracts"),
        ("delta", "Thirty days"),
        ("completed", "Thirty days"),
    ]


def test_chat_agent_surfaces_tool_errors_before_tool_events() -> None:
    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=lambda tools: ToolErrorAgent(tools),
    )

    events = list(
        service.stream(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="Summarize this contract",
        )
    )

    assert [(event.type, event.content) for event in events] == [
        ("error", "Vercel AI Gateway rerank request was rejected."),
    ]


def test_chat_agent_ignores_nonterminal_completed_lifecycle_events() -> None:
    service = AgnoChatAgentService(
        config=OpenAIChatConfig(api_key="openai-key", model_id="gpt-5.6-luna"),
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=FakeReader(),
        agent_builder=lambda tools: LifecycleEventAgent(tools),
    )

    events = list(
        service.stream(
            workspace_id="workspace-a",
            user_id="user-a",
            session_id="chat-a",
            message="Summarize this contract",
        )
    )

    assert [(event.type, event.content) for event in events] == [
        ("delta", "Thirty days"),
        ("completed", "Thirty days"),
    ]


def _scoped_tools(*, contract_id: str | None = None) -> tuple[Any, FakeReader, Any]:
    from contractmate.services.chat_agent import _ScopedReadOnlyTools

    evidence = _RunEvidenceRegistry()
    reader = FakeReader()
    tools = _ScopedReadOnlyTools(
        workspace_id="workspace-a",
        retriever=FakeRetriever(),  # type: ignore[arg-type]
        reader=reader,
        evidence=evidence,
        contract_id=contract_id,
    )
    return tools, reader, evidence


def test_search_results_include_the_real_file_name_and_an_in_app_document_link() -> None:
    tools, reader, _evidence = _scoped_tools()

    result = tools.search_contract_context("notice period")[0]

    assert result["document_title"] == "Services agreement"
    assert result["file_name"] == "Services_Agreement_2026.pdf"
    assert result["document_link"] == "/contracts/contract-7?tab=document"
    assert "contract_id" not in result
    assert ("documents", "workspace-a", "contract-7") in reader.calls


def test_answer_may_link_a_document_returned_in_the_same_run() -> None:
    tools, _reader, evidence = _scoped_tools()
    tools.search_contract_context("notice period")

    cited = evidence.resolve_citations(
        "The file is [Services_Agreement_2026.pdf](/contracts/contract-7?tab=document). "
        "Notice is thirty days [S1]."
    )

    assert [source.source_id for source in cited] == ["S1"]


def test_answer_may_not_link_a_document_the_tools_did_not_return() -> None:
    tools, _reader, evidence = _scoped_tools()
    tools.search_contract_context("notice period")

    with pytest.raises(CitationIntegrityError):
        evidence.resolve_citations("See [Other.pdf](/contracts/contract-999?tab=document).")


def test_answer_may_not_include_external_or_other_links() -> None:
    tools, _reader, evidence = _scoped_tools()
    tools.search_contract_context("notice period")

    with pytest.raises(CitationIntegrityError):
        evidence.resolve_citations("Download [the PDF](https://files.example.com/contract-7.pdf).")
    with pytest.raises(CitationIntegrityError):
        evidence.resolve_citations("Open [the review](/contracts/contract-7?tab=review).")


def test_selected_contract_summary_includes_its_file_name_and_link() -> None:
    tools, _reader, evidence = _scoped_tools(contract_id="contract-7")

    summary = tools.get_selected_contract_summary()

    assert summary is not None
    assert summary["file_name"] == "Services_Agreement_2026.pdf"
    assert summary["document_link"] == "/contracts/contract-7?tab=document"
    assert evidence.resolve_citations("Open [it](/contracts/contract-7?tab=document).") == ()


def test_instructions_tell_the_agent_to_share_the_returned_name_and_link() -> None:
    assert "document_link" in CHAT_AGENT_INSTRUCTIONS
    assert "file_name" in CHAT_AGENT_INSTRUCTIONS


def test_query_match_finds_exact_phrases_ignoring_case_spacing_and_punctuation() -> None:
    from contractmate.services.chat_agent import _query_match

    text = "This letter is issued by NirvanaAIsutra Private Limited to Salomi Naik (the Employee)."

    assert _query_match("salomi naik", text) == (True, ["salomi", "naik"])
    # A whole-phrase match means every query word is present, even when the
    # contract writes them joined together.
    assert _query_match("Nirvana AI sutra", text) == (True, ["nirvana", "ai", "sutra"])
    assert _query_match("NIRVANAAISUTRA", text)[0] is True


def test_query_match_reports_no_match_for_names_absent_from_the_text() -> None:
    from contractmate.services.chat_agent import _query_match

    header = "राष्ट्रीय न्यायालयिक विज्ञान विश्वविद्यालय (राष्ट्रीय महत्त्व का संस्थान, गृह मंत्रालय, भारत सरकार)"

    assert _query_match("Salomi Naik", header) == (False, [])
    assert _query_match("who is Salomi Naik", "Mr. Piyush Aryan, Chandigarh University") == (False, [])


def test_query_match_lists_partial_term_matches_without_a_phrase_match() -> None:
    from contractmate.services.chat_agent import _query_match

    matched, terms = _query_match("Salomi Naik", "Prepared by R. Naik, Registrar.")

    assert matched is False
    assert terms == ["naik"]


def test_query_match_handles_short_acronyms_and_non_latin_text() -> None:
    from contractmate.services.chat_agent import _query_match

    assert _query_match("DP", 'In this Agreement, "DP" means the Data Processor.') == (True, ["dp"])
    assert _query_match("DP", "The Data Processor shall comply.") == (False, [])
    assert _query_match("गृह मंत्रालय", "गृह मंत्रालय MINISTRY OF HOME AFFAIRS")[0] is True


def test_search_results_report_whether_the_query_literally_appears() -> None:
    tools, _reader, _evidence = _scoped_tools()

    hit = tools.search_contract_context("thirty days notice")[0]
    miss = tools.search_contract_context("Salomi Naik")[0]

    assert hit["exact_phrase_match"] is True
    assert hit["matched_terms"] == ["thirty", "days", "notice"]
    assert miss["exact_phrase_match"] is False
    assert miss["matched_terms"] == []


def test_instructions_require_a_literal_match_before_saying_something_appears() -> None:
    assert "exact_phrase_match" in CHAT_AGENT_INSTRUCTIONS
    assert "matched_terms" in CHAT_AGENT_INSTRUCTIONS
