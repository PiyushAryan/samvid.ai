from __future__ import annotations

from types import SimpleNamespace

from contractmate.ai.openrouter import EmbeddingVector
from contractmate.ai.retrieval import RetrievalQuery
from contractmate.services.chat_runtime import DatabaseHybridRetriever


class _Embeddings:
    def embed_documents(self, texts):
        return (EmbeddingVector(index=0, values=(1.0,)),)


class _EmptyReranker:
    def rerank(self, **_kwargs):
        return ()


class _Repository:
    def hybrid_search(self, **kwargs):
        assert kwargs["contract_id"] == "contract-1"
        chunk = SimpleNamespace(
            id="chunk-1",
            contract_id="contract-1",
            contract_version_id="version-1",
            page_start=2,
            page_end=2,
            content="Web Designer Trainee in the Web Development Department",
            metadata={"source": "parsed_document"},
        )
        return [SimpleNamespace(chunk=chunk, fused_score=0.8, lexical_score=1.0, semantic_score=0.7)]


def test_database_retriever_falls_back_to_fused_candidates_when_reranker_is_empty() -> None:
    retriever = DatabaseHybridRetriever(
        repository=_Repository(),  # type: ignore[arg-type]
        embeddings=_Embeddings(),  # type: ignore[arg-type]
        reranker=_EmptyReranker(),  # type: ignore[arg-type]
    )

    results = retriever.retrieve(
        RetrievalQuery(
            workspace_id="workspace-1",
            text="web designer",
            limit=5,
            candidate_limit=10,
            filters={"contract_id": "contract-1"},
        )
    )

    assert len(results) == 1
    assert results[0].chunk.text.startswith("Web Designer Trainee")
    assert results[0].rerank_score is None
    assert results[0].sources == ("lexical", "vector")


def test_database_reader_returns_document_names_only_for_the_requested_workspace() -> None:
    import sqlite3

    from contractmate.db.models import SQLITE_SCHEMA_SQL
    from contractmate.services.chat_runtime import DatabaseContractReader

    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    connection.executescript(SQLITE_SCHEMA_SQL)
    for contract_id, workspace_id, title, filename in (
        ("contract-1", "workspace-1", "Contract", "Appointment_Letter.pdf"),
        ("contract-2", "workspace-2", "Other", "Other_Workspace.pdf"),
    ):
        connection.execute(
            "INSERT INTO contracts(id, workspace_id, email_thread_id, title, status, current_version_id, created_by) "
            "VALUES (?, ?, ?, ?, 'review_ready', ?, 'user@example.com')",
            (contract_id, workspace_id, f"thread-{contract_id}", title, f"version-{contract_id}"),
        )
        connection.execute(
            "INSERT INTO contract_versions(id, contract_id, version_number, original_filename, mime_type, "
            "size_bytes, sha256, s3_object_key, uploaded_by) "
            "VALUES (?, ?, 1, ?, 'application/pdf', 100, ?, ?, 'user@example.com')",
            (f"version-{contract_id}", contract_id, filename, f"sha-{contract_id}", f"object-{contract_id}"),
        )
    connection.commit()
    reader = DatabaseContractReader(connection)

    documents = reader.get_contract_documents(workspace_id="workspace-1", contract_ids=["contract-1", "contract-2"])
    summary = reader.get_contract_summary(workspace_id="workspace-1", contract_id="contract-1")

    assert documents == {
        "contract-1": {"title": "Contract", "file_name": "Appointment_Letter.pdf", "mime_type": "application/pdf"}
    }
    assert reader.get_contract_documents(workspace_id="workspace-1", contract_ids=[]) == {}
    assert summary is not None and summary["file_name"] == "Appointment_Letter.pdf"
