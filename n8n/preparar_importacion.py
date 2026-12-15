#!/usr/bin/env python3
"""Rellena los marcadores de un workflow antes de importarlo a n8n. El resultado NO va al repo.

Uso: TELEGRAM_CHAT_ID=... CRED_TELEGRAM=... CRED_PG=... CRED_GEMINI=... \
     python3 n8n/preparar_importacion.py n8n/empleo-digest-telegram.json > /ruta/fuera/del/repo.json
"""
import os
import re
import sys

MARCAS = {"__TELEGRAM_CHAT_ID__": "TELEGRAM_CHAT_ID", "__CRED_TELEGRAM__": "CRED_TELEGRAM",
          "__CRED_PG__": "CRED_PG", "__CRED_GEMINI__": "CRED_GEMINI"}

texto = open(sys.argv[1], encoding="utf-8").read()
for marca, variable in MARCAS.items():
    if marca not in texto:
        continue
    valor = os.environ.get(variable, "")
    if not re.fullmatch(r"-?\d+" if variable == "TELEGRAM_CHAT_ID" else r"[A-Za-z0-9_-]+", valor):
        sys.exit(f"Falta o es inválida la variable {variable}")
    texto = texto.replace(marca, valor)
sys.stdout.write(texto)
