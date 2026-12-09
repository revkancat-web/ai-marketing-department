"""OAuth state + PKCE bookkeeping, token encryption, and settings validation."""
from __future__ import annotations

import base64
import hashlib
import os
import unittest

from cryptography.fernet import Fernet

from backend.app import config, security
from backend.app.config import settings
from backend.app.security import PendingAuthStore, VaultError
from tests._support import IsolatedSettings


def s256(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")


class PkceTests(unittest.TestCase):
    def test_challenge_is_s256_of_verifier(self):
        verifier, challenge = security.pkce_pair()
        self.assertTrue(43 <= len(verifier) <= 128)
        self.assertEqual(challenge, s256(verifier))
        self.assertNotIn("=", challenge)

    def test_pairs_are_unique(self):
        self.assertEqual(len({security.pkce_pair()[0] for _ in range(50)}), 50)


class StateValidationTests(unittest.TestCase):
    def setUp(self):
        self.store = PendingAuthStore()

    def test_matching_state_and_browser_return_verifier_exactly_once(self):
        state, challenge = self.store.begin("browser-a")
        verifier = self.store.consume(state, "browser-a")
        self.assertIsNotNone(verifier)
        self.assertEqual(s256(verifier), challenge)
        self.assertIsNone(self.store.consume(state, "browser-a"), "state must be single-use")

    def test_other_browser_is_rejected_and_state_is_burned(self):
        state, _ = self.store.begin("browser-a")
        self.assertIsNone(self.store.consume(state, "browser-b"))
        self.assertIsNone(self.store.consume(state, "browser-a"))

    def test_missing_browser_binding_burns_state(self):
        state, _ = self.store.begin("browser-a")
        self.assertIsNone(self.store.consume(state, None))
        self.assertIsNone(self.store.consume(state, "browser-a"))

    def test_unknown_or_empty_state_is_rejected(self):
        self.store.begin("browser-a")
        for state in ("forged-state", "", None):
            self.assertIsNone(self.store.consume(state, "browser-a"))

    def test_expired_state_is_rejected(self):
        store = PendingAuthStore(ttl_seconds=-1)
        state, _ = store.begin("browser-a")
        self.assertIsNone(store.consume(state, "browser-a"))

    def test_store_is_bounded(self):
        store = PendingAuthStore(max_entries=3)
        for i in range(10):
            store.begin(f"browser-{i}")
        self.assertLessEqual(len(store), 3)

    def test_states_are_unguessable(self):
        states = {self.store.begin("b")[0] for _ in range(15)}
        self.assertEqual(len(states), 15)
        self.assertTrue(all(len(s) >= 40 for s in states))


class TokenEncryptionTests(IsolatedSettings, unittest.TestCase):
    SECRET = "1//unit-test-refresh-token-plaintext"

    def test_round_trip_and_ciphertext_hides_plaintext(self):
        ciphertext = security.encrypt(self.SECRET)
        self.assertNotIn(self.SECRET, ciphertext)
        self.assertNotIn("unit-test-refresh", ciphertext)
        self.assertEqual(security.decrypt(ciphertext), self.SECRET)

    def test_same_value_encrypts_differently_each_time(self):
        self.assertNotEqual(security.encrypt(self.SECRET), security.encrypt(self.SECRET))

    def test_missing_key_is_refused(self):
        settings.token_encryption_key = ""
        with self.assertRaises(VaultError):
            security.encrypt(self.SECRET)

    def test_invalid_key_is_refused(self):
        settings.token_encryption_key = "not-a-fernet-key"
        with self.assertRaises(VaultError):
            security.encrypt(self.SECRET)

    def test_wrong_key_cannot_decrypt_and_error_leaks_nothing(self):
        ciphertext = security.encrypt(self.SECRET)
        settings.token_encryption_key = Fernet.generate_key().decode("ascii")
        with self.assertRaises(VaultError) as ctx:
            security.decrypt(ciphertext)
        self.assertNotIn(self.SECRET, str(ctx.exception))
        self.assertNotIn(settings.token_encryption_key, str(ctx.exception))


class ConfigTests(IsolatedSettings, unittest.TestCase):
    def test_example_placeholders_count_as_missing(self):
        os.environ["MMI_UNIT_TEST_VALUE"] = "YOUR_WEB_CLIENT_ID"
        try:
            self.assertEqual(config._env("MMI_UNIT_TEST_VALUE"), "")
        finally:
            del os.environ["MMI_UNIT_TEST_VALUE"]

    def test_complete_settings_are_configured(self):
        self.assertEqual(settings.missing_oauth_settings(), [])

    def test_missing_secret_is_reported(self):
        settings.google_client_secret = ""
        self.assertIn("GOOGLE_CLIENT_SECRET", settings.missing_oauth_settings())

    def test_redirect_uri_must_be_loopback_callback(self):
        for bad in ("https://example.com/auth/google/callback",
                    "http://127.0.0.1:8000/somewhere-else",
                    "http://0.0.0.0:8000/auth/google/callback"):
            settings.google_redirect_uri = bad
            self.assertIn("GOOGLE_REDIRECT_URI (invalid)", settings.missing_oauth_settings(), bad)


if __name__ == "__main__":
    unittest.main()
