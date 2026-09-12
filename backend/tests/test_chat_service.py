import uuid
from types import SimpleNamespace

import pytest

from app.schemas.chat import ChatRequest
from app.services import chat_service


class RecordingDb:
    """Enough of an AsyncSession to watch what get_or_create_session writes."""

    def __init__(self, session: SimpleNamespace) -> None:
        self.session = session
        self.commits = 0

    async def get(self, _model: object, _pk: uuid.UUID) -> SimpleNamespace:
        return self.session

    async def commit(self) -> None:
        self.commits += 1

    async def refresh(self, _obj: object) -> None:
        pass


@pytest.mark.asyncio
async def test_an_empty_request_context_clears_the_stored_one() -> None:
    session = SimpleNamespace(id=uuid.uuid4(), context={"type": "run", "run_id": str(uuid.uuid4())})
    db = RecordingDb(session)

    result = await chat_service.get_or_create_session(
        db, ChatRequest(session_id=session.id, message="and now?", context={})
    )

    assert result is session
    assert session.context == {}
    assert db.commits == 1


@pytest.mark.asyncio
async def test_a_new_request_context_replaces_the_stored_one() -> None:
    new_run_id = uuid.uuid4()
    session = SimpleNamespace(id=uuid.uuid4(), context={"type": "run", "run_id": str(uuid.uuid4())})
    db = RecordingDb(session)

    await chat_service.get_or_create_session(
        db,
        ChatRequest(
            session_id=session.id,
            message="why?",
            context={"type": "run", "run_id": str(new_run_id)},
        ),
    )

    assert session.context == {"type": "run", "run_id": str(new_run_id)}
    assert db.commits == 1


@pytest.mark.asyncio
async def test_an_unchanged_context_writes_nothing() -> None:
    context = {"type": "run", "run_id": str(uuid.uuid4())}
    session = SimpleNamespace(id=uuid.uuid4(), context=dict(context))
    db = RecordingDb(session)

    await chat_service.get_or_create_session(
        db, ChatRequest(session_id=session.id, message="again", context=context)
    )

    assert db.commits == 0
