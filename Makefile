.PHONY: run test build check clean docker-build docker-up

run:
	python3 -m server.edge_server

test:
	python3 -m unittest discover -s tests -v

build:
	python3 scripts/build.py

check: test build

clean:
	rm -rf dist

docker-build:
	docker build -t pastel-skyline-edge:latest .

docker-up:
	docker compose up --build
