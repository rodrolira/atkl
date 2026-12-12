"""Bucket contra moto (S3 en memoria): misma API que R2."""

import boto3
import pytest
from moto import mock_aws

from radar.storage import Storage, StorageError


@pytest.fixture()
def store(monkeypatch):
    for k in ("AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"):
        monkeypatch.setenv(k, "testing")
    with mock_aws():
        client = boto3.client("s3", region_name="us-east-1")
        client.create_bucket(Bucket="radar-test")
        yield Storage("radar-test", client)


def test_upload_download_roundtrip(store, tmp_path):
    src = tmp_path / "a.bin"
    src.write_bytes(b"\x00\x01" * 1000)
    store.upload(src, "sets/1/a.bin", "audio/mpeg")
    out = store.download("sets/1/a.bin", tmp_path / "sub" / "b.bin")
    assert out.read_bytes() == src.read_bytes()


def test_missing_object(store, tmp_path):
    assert store.download_if_exists("no/existe.npz", tmp_path / "x") is None
    with pytest.raises(StorageError):
        store.download("no/existe.npz", tmp_path / "y")


def test_delete(store, tmp_path):
    src = tmp_path / "a.bin"
    src.write_bytes(b"x")
    store.upload(src, "masters/1/a.wav")
    store.delete("masters/1/a.wav")
    assert store.download_if_exists("masters/1/a.wav", tmp_path / "z") is None


def test_from_env_lists_missing_variables(monkeypatch):
    for k in ("RADAR_S3_ENDPOINT", "RADAR_S3_BUCKET", "RADAR_S3_ACCESS_KEY_ID", "RADAR_S3_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(k, raising=False)
    with pytest.raises(StorageError, match="RADAR_S3_BUCKET"):
        Storage.from_env()
