"""Bucket de objetos (Cloudflare R2 o cualquier API S3), privado.

El worker sólo usa sus propias credenciales y nunca firma URLs públicas: las
URLs firmadas para el navegador las emite Express (Fase 4). Acá sólo se baja,
se sube y se borra con la API.

Distribución de claves en el bucket:
    masters/<track_id>/<archivo>        original subido desde el panel (se borra al indexar)
    audio/<track_id>.flac               copia mono 22,05 kHz: lo que se reindexa
    fingerprints/<versión>/<track_id>.npz
    fingerprints/<versión>/background.npz   stop list de tracks ajenos
    sets/<set_id>/<archivo>
"""

import os
from dataclasses import dataclass
from pathlib import Path

ENV = ("RADAR_S3_ENDPOINT", "RADAR_S3_BUCKET", "RADAR_S3_ACCESS_KEY_ID", "RADAR_S3_SECRET_ACCESS_KEY")


class StorageError(RuntimeError):
    pass


@dataclass
class Storage:
    bucket: str
    client: object  # boto3 S3 client

    @classmethod
    def from_env(cls) -> "Storage":
        missing = [k for k in ENV if not os.environ.get(k)]
        if missing:
            raise StorageError(f"Faltan variables de entorno: {', '.join(missing)}")
        import boto3
        from botocore.config import Config

        client = boto3.client(
            "s3",
            endpoint_url=os.environ["RADAR_S3_ENDPOINT"],
            aws_access_key_id=os.environ["RADAR_S3_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["RADAR_S3_SECRET_ACCESS_KEY"],
            region_name=os.environ.get("RADAR_S3_REGION", "auto"),  # R2 usa "auto"
            config=Config(retries={"max_attempts": 5, "mode": "standard"}),
        )
        return cls(os.environ["RADAR_S3_BUCKET"], client)

    def download(self, key: str, dest: str | Path) -> Path:
        """A disco, por partes: un set de 2 GB no pasa por la RAM."""
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            self.client.download_file(self.bucket, key, str(dest))
        except Exception as e:  # botocore tiene una jerarquía de errores enorme
            raise StorageError(f"No pude bajar {key}: {e}") from e
        return dest

    def upload(self, src: str | Path, key: str, content_type: str = "application/octet-stream") -> None:
        try:
            self.client.upload_file(str(src), self.bucket, key, ExtraArgs={"ContentType": content_type})
        except Exception as e:
            raise StorageError(f"No pude subir {key}: {e}") from e

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    def download_if_exists(self, key: str, dest: str | Path) -> Path | None:
        """None sólo si el objeto no existe; cualquier otro error se propaga."""
        from botocore.exceptions import ClientError

        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
        except ClientError as e:
            if e.response.get("Error", {}).get("Code") in ("404", "NoSuchKey", "NotFound"):
                return None
            raise StorageError(f"No pude consultar {key}: {e}") from e
        return self.download(key, dest)


def fingerprint_key(algo_version: str, track_id: int) -> str:
    return f"fingerprints/{algo_version}/{track_id}.npz"


def background_key(algo_version: str) -> str:
    return f"fingerprints/{algo_version}/background.npz"


def clip_key(set_id: int, detection_id: int) -> str:
    return f"clips/{set_id}/{detection_id}.mp3"


def audio_key(track_id: int) -> str:
    return f"audio/{track_id}.flac"
