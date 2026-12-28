import pytest

from ultron.connectors import whatsapp_auth
from ultron.connectors.whatsapp_auth import WhatsAppAuthError


class FakeChannel:
    def __init__(self, state="qr"):
        self._state = state
        self.qr_data_url = "data:image/png;base64,QR" if state == "qr" else ""
        self.phone = ""
        self.last_error = ""
        self.disconnected = False
        self.logged_out = False

    def connect(self):
        pass

    def disconnect(self):
        self.disconnected = True

    def logout(self):
        self.logged_out = True

    def link_state(self):
        return self._state


@pytest.fixture(autouse=True)
def clean_pending():
    whatsapp_auth._PENDING.clear()
    whatsapp_auth._CANCELLED.clear()
    yield
    whatsapp_auth._PENDING.clear()
    whatsapp_auth._CANCELLED.clear()


def test_start_returns_qr_and_defaults_to_ask():
    fake = FakeChannel()
    started = whatsapp_auth.start_whatsapp_link(channel_factory=lambda: fake)
    assert started["state"] == "waiting"
    assert started["qr_data_url"].startswith("data:image/png")
    assert started["permission"] == "ask"


def test_status_connected_carries_phone_and_permission():
    fake = FakeChannel()
    started = whatsapp_auth.start_whatsapp_link("ask", channel_factory=lambda: fake)
    fake._state = "connected"
    fake.phone = "249900000000"
    status = whatsapp_auth.whatsapp_link_status(started["pending_id"])
    assert status["state"] == "connected"
    assert status["phone"] == "249900000000"
    assert status["permission"] == "ask"
    whatsapp_auth.finish_whatsapp_link(started["pending_id"])
    assert not fake.disconnected  # bridge keeps running after linking


def test_cancel_stops_bridge_and_reports_cancelled():
    fake = FakeChannel()
    started = whatsapp_auth.start_whatsapp_link(channel_factory=lambda: fake)
    whatsapp_auth.cancel_whatsapp_link(started["pending_id"])
    assert fake.disconnected
    status = whatsapp_auth.whatsapp_link_status(started["pending_id"])
    assert status["state"] == "error"
    assert "cancelled" in status["error"]


def test_bridge_error_is_a_setup_message():
    fake = FakeChannel(state="error")
    fake.last_error = "node missing"
    with pytest.raises(WhatsAppAuthError, match="Node.js"):
        whatsapp_auth.start_whatsapp_link(channel_factory=lambda: fake)
    assert fake.disconnected


def test_bad_permission_rejected():
    with pytest.raises(WhatsAppAuthError):
        whatsapp_auth.start_whatsapp_link("everything", channel_factory=FakeChannel)


def test_disconnect_logs_out_and_deletes_session(tmp_path):
    fake = FakeChannel()
    whatsapp_auth.start_whatsapp_link(channel_factory=lambda: fake)
    auth = tmp_path / "auth"
    auth.mkdir()
    (auth / "creds.json").write_text("{}")
    whatsapp_auth.disconnect_whatsapp_account(auth_dir=auth)
    assert fake.logged_out
    assert not auth.exists()
