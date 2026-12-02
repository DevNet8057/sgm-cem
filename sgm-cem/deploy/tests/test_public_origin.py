"""Tests sans réseau pour les origines publiques de la recette SGM-CEM."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import tempfile
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch


DEPLOY_DIR = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "verify_production", DEPLOY_DIR / "verify-production.py"
)
assert SPEC is not None and SPEC.loader is not None
verify_production = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify_production)


class PublicHostnameTests(unittest.TestCase):
    def test_accepte_les_hotes_attendus(self) -> None:
        for hostname in (
            "16.16.63.155",
            "sgm-cem.16-16-63-155.sslip.io",
            "sgm-cem.16-170-15-97.sslip.io",
            "sgm-cem-16-170-15-97.sslip.io",
            "sgm-cem.0-255-0-255.sslip.io",
        ):
            with self.subTest(hostname=hostname):
                self.assertTrue(
                    verify_production.is_allowed_production_hostname(hostname)
                )

    def test_refuse_les_hotes_hors_perimetre(self) -> None:
        for hostname in (
            "sgm-cem.256-170-15-97.sslip.io",
            "sgm-cem-999-170-15-97.sslip.io",
            "sgm-cem.01-170-15-97.sslip.io",
            "sgm-cem.١٦-١٧٠-١٥-٩٧.sslip.io",
            "sgm-cem.1-2-3-4.ſslip.io",
            "sgm-cem.1-2-3-4.sslıp.io",
            "sgm-cem.16-170-97.sslip.io",
            "sgm-cem.16-170-15-97-1.sslip.io",
            "other.16-170-15-97.sslip.io",
            "sgm-cem.16-170-15-97.evil.test",
            "sgm-cem.16-170-15-97.sslip.io.",
        ):
            with self.subTest(hostname=hostname):
                self.assertFalse(
                    verify_production.is_allowed_production_hostname(hostname)
                )


class CredentialOriginTests(unittest.TestCase):
    def read_origin(self, origin: str) -> str:
        with tempfile.TemporaryDirectory() as directory:
            app_dir = Path(directory)
            credentials = app_dir / ".deployment-credentials.env.local"
            credentials.write_text(
                f"URL={origin}\nEMAIL=recette@example.test\nPASSWORD=mot-de-passe-factice\n",
                encoding="utf-8",
            )
            with patch.object(verify_production, "APP_DIR", app_dir):
                return verify_production.read_credentials()["URL"]

    def test_accepte_la_nouvelle_origine(self) -> None:
        self.assertEqual(
            self.read_origin("https://sgm-cem.16-170-15-97.sslip.io"),
            "https://sgm-cem.16-170-15-97.sslip.io",
        )

    def test_refuse_origines_invalides(self) -> None:
        invalid_origins = (
            "http://sgm-cem.16-170-15-97.sslip.io",
            "https://sgm-cem.16-170-15-97.sslip.io:444",
            "https://user:secret@sgm-cem.16-170-15-97.sslip.io",
            "https://sgm-cem.16-170-15-97.sslip.io/dashboard",
            "https://sgm-cem.16-170-15-97.sslip.io?next=https://evil.test",
            "https://sgm-cem.16-170-15-97.sslip.io#section",
            "https://sgm-cem.16-170-15-97.sslip.io.evil.test",
        )
        for origin in invalid_origins:
            with self.subTest(origin=origin):
                with self.assertRaisesRegex(ValueError, "URL privée invalide"):
                    self.read_origin(origin)


class SameOriginRedirectTests(unittest.TestCase):
    def setUp(self) -> None:
        self.origin = "https://sgm-cem.16-170-15-97.sslip.io"
        self.handler = verify_production.SameOriginRedirectHandler(self.origin)
        self.request = urllib.request.Request(self.origin + "/api/health")

    def test_accepte_une_redirection_de_meme_origine(self) -> None:
        redirected = self.handler.redirect_request(
            self.request,
            None,
            302,
            "Found",
            {},
            self.origin + "/dashboard",
        )
        self.assertEqual(redirected.full_url, self.origin + "/dashboard")

    def test_bloque_une_redirection_hors_origine(self) -> None:
        for target in (
            "http://sgm-cem.16-170-15-97.sslip.io/dashboard",
            "https://sgm-cem.16-170-15-97.sslip.io.evil.test/dashboard",
            "https://sgm-cem.16-170-15-97.sslip.io:0/dashboard",
        ):
            with self.subTest(target=target):
                with self.assertRaises(urllib.error.HTTPError) as raised:
                    self.handler.redirect_request(
                        self.request, None, 302, "Found", {}, target
                    )
                raised.exception.close()


if __name__ == "__main__":
    unittest.main()
